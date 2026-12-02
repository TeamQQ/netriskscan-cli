import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  privateDecrypt,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { DEFAULT_BASE_URL } from "../client/NetRiskScanClient.js";
import { CliError } from "../output/errors.js";
import { AUTHORIZATION_PAGE, openAuthorizationBrowser, WEB_PAGES } from "../utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
} from "../utils/credentials.js";
import { ExitCode } from "../utils/exitCode.js";
import { CLI_ID, getInstallationId } from "../utils/installation.js";

const AUTHORIZATION_PATH = "/v1/cli/authorization";
const AUTHORIZATION_LIFETIME_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 5_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const generateRsa = promisify(generateKeyPair);

interface PendingAuthorization {
  transactionId: string;
  installationId: string;
  state: string;
  codeVerifier: string;
  privateKey: string;
  deadline: number;
  authorizationCode?: string;
}

type JsonObject = Record<string, unknown>;

function authError(code: string, message: string, url?: string): CliError {
  return new CliError(code, message, ExitCode.AuthError, url);
}

function invalidResponse(): CliError {
  return authError(
    "invalid_auth_response",
    "NetRiskScan returned an invalid authorization response.",
  );
}

function expired(): CliError {
  return authError(
    "transaction_expired",
    "Google authorization expired. Run the command again to start a new session.",
  );
}

function checkedExpiry(value: unknown, deadline: number): number {
  const timestamp = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp)) throw invalidResponse();
  const earliest = Math.min(deadline, timestamp);
  if (earliest <= Date.now()) throw expired();
  return earliest;
}

async function pendingAuthorization(installationId: string): Promise<PendingAuthorization> {
  const saved = await authorizationStorage.read();
  if (saved) {
    let data: unknown;
    try {
      data = JSON.parse(Buffer.from(saved).toString("utf8"));
    } catch {
      throw authError(
        "invalid_local_authorization",
        "The saved authorization could not be read. Run netriskscan auth logout to clear it and try again.",
      );
    }
    if (data && typeof data === "object") {
      const pending = data as Partial<PendingAuthorization>;
      if (
        pending.installationId === installationId &&
        typeof pending.deadline === "number" &&
        pending.deadline > Date.now() &&
        typeof pending.transactionId === "string" &&
        CLI_ID.test(pending.transactionId) &&
        typeof pending.state === "string" &&
        TOKEN.test(pending.state) &&
        typeof pending.codeVerifier === "string" &&
        TOKEN.test(pending.codeVerifier) &&
        typeof pending.privateKey === "string" &&
        (pending.authorizationCode === undefined || TOKEN.test(pending.authorizationCode))
      ) {
        return pending as PendingAuthorization;
      }
    }
  }

  const { privateKey } = await generateRsa("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const pending: PendingAuthorization = {
    transactionId: randomUUID().replaceAll("-", ""),
    installationId,
    state: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(32).toString("base64url"),
    privateKey: privateKey.toString("base64"),
    deadline: Date.now() + AUTHORIZATION_LIFETIME_MS,
  };
  privateKey.fill(0);
  await persist(pending);
  return pending;
}

async function persist(pending: PendingAuthorization): Promise<void> {
  const secret = Buffer.from(JSON.stringify(pending));
  try {
    await authorizationStorage.save(secret);
  } finally {
    secret.fill(0);
  }
}

async function pause(milliseconds: number, deadline: number, signal: AbortSignal): Promise<void> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw expired();
  await wait(Math.min(remaining, milliseconds), undefined, { signal });
}

async function post(
  path: string,
  body: object,
  deadline: number,
  signal: AbortSignal,
  polling = false,
): Promise<{ data: JsonObject; delay?: number }> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw expired();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, Math.min(10_000, remaining));
    signal.addEventListener("abort", abort, { once: true });
    let response: Response | undefined;
    let data: JsonObject | undefined;
    try {
      response = await fetch(`${DEFAULT_BASE_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        redirect: "error",
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      if (response.status === 204 && path.endsWith("/acknowledge")) return { data: {} };
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        data = parsed as JsonObject;
    } catch {
      // A retried request uses the same transaction, verifier and code.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    signal.throwIfAborted();
    if (response?.ok && data && !path.endsWith("/acknowledge")) return { data };
    const status = response?.status;
    const seconds = Number(response?.headers.get("retry-after") ?? 0);
    const backoff = Math.max(
      polling ? POLL_INTERVAL_MS : 1_000,
      Number.isFinite(seconds) ? seconds * 1000 : 0,
    );
    if (polling && (status === 429 || status === 503 || !response))
      return { data: {}, delay: backoff };
    if (attempt < 2 && (status === 429 || status === 503 || !response || (response?.ok && !data))) {
      await pause(backoff, deadline, signal);
      continue;
    }
    if (!response)
      throw new CliError(
        "network_error",
        "Could not reach NetRiskScan during Google authorization.",
        ExitCode.ApiError,
      );
    const code = (data?.error as { code?: unknown } | undefined)?.code;
    if (status === 410) throw expired();
    if (status === 401)
      throw authError(
        "invalid_transaction_proof",
        "NetRiskScan rejected the authorization proof. Start a new authorization.",
      );
    if (code === "installation_already_authorized" || code === "key_limit_reached") {
      throw authError(
        code,
        "This account already has a key for this installation or has reached its key limit. Manage your keys in the Developer Console.",
        WEB_PAGES.keys,
      );
    }
    if (code === "already_delivered" || code === "key_unavailable") {
      throw authError(
        code,
        "This authorization cannot deliver a key. Check your local credentials and the Developer Console.",
        WEB_PAGES.keys,
      );
    }
    if (code === "account_not_active")
      throw authError(code, "An active, verified developer account is required.");
    if (status === 429 || status === 503) {
      throw new CliError(
        "authorization_unavailable",
        "NetRiskScan authorization is temporarily unavailable. Try again.",
        status === 429 ? ExitCode.RateLimitOrQuota : ExitCode.ApiError,
      );
    }
    throw invalidResponse();
  }
}

function validatedBrowserUrl(data: JsonObject, pending: PendingAuthorization): string {
  const { transactionId, state } = pending;
  const hash = `#transactionId=${transactionId}&state=${state}&purpose=authorization`;
  const confirmation = createHash("sha256").update(state).digest("hex").slice(0, 8).toUpperCase();
  if (
    data.transactionId !== transactionId ||
    data.browserUrl !== AUTHORIZATION_PAGE + hash ||
    data.confirmationCode !== confirmation ||
    data.intervalSeconds !== POLL_INTERVAL_MS / 1000
  ) {
    throw invalidResponse();
  }
  return data.browserUrl;
}

async function pollForCode(
  path: string,
  pending: PendingAuthorization,
  signal: AbortSignal,
): Promise<string> {
  let delay = POLL_INTERVAL_MS;
  while (true) {
    await pause(delay, pending.deadline, signal);
    const result = await post(
      `${path}/poll`,
      { codeVerifier: pending.codeVerifier },
      pending.deadline,
      signal,
      true,
    );
    if (result.delay !== undefined) {
      delay = result.delay;
      continue;
    }
    delay = POLL_INTERVAL_MS;
    const { status, authorizationCode, expiresAt } = result.data;
    pending.deadline = checkedExpiry(expiresAt, pending.deadline);
    if (
      status === "authorized" &&
      typeof authorizationCode === "string" &&
      TOKEN.test(authorizationCode)
    )
      return authorizationCode;
    if (status === "issued" || status === "delivered") {
      throw authError(
        "already_delivered",
        "The transaction has already exchanged its code. Check your stored key or manage it in the Developer Console.",
        WEB_PAGES.keys,
      );
    }
    if (status !== "pending" || authorizationCode !== null) throw invalidResponse();
  }
}

function decryptKey(data: JsonObject, privateKey: ReturnType<typeof createPrivateKey>): string {
  const ciphertext =
    typeof data.encryptedApiKey === "string"
      ? Buffer.from(data.encryptedApiKey, "base64")
      : undefined;
  if (
    data.encryption !== "RSA-OAEP-256" ||
    typeof data.keyId !== "string" ||
    !data.keyId ||
    ciphertext?.length !== 256
  ) {
    throw invalidResponse();
  }
  try {
    const bytes = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      ciphertext,
    );
    try {
      const key = bytes.toString("utf8");
      if (!/^nrs_live_[A-Za-z0-9_-]+$/.test(key) || key.length > 160) throw invalidResponse();
      return key;
    } finally {
      bytes.fill(0);
    }
  } catch {
    throw invalidResponse();
  }
}

export async function authorizeGoogle(): Promise<string> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  try {
    const pending = await pendingAuthorization(await getInstallationId());
    const privateKey = createPrivateKey({
      key: Buffer.from(pending.privateKey, "base64"),
      type: "pkcs8",
      format: "der",
    });
    const path = `${AUTHORIZATION_PATH}/${pending.transactionId}`;
    if (!pending.authorizationCode) {
      const { data } = await post(
        AUTHORIZATION_PATH,
        {
          transactionId: pending.transactionId,
          installationId: pending.installationId,
          state: pending.state,
          codeChallenge: createHash("sha256").update(pending.codeVerifier).digest("base64url"),
          publicKey: createPublicKey(privateKey)
            .export({ type: "spki", format: "der" })
            .toString("base64"),
        },
        pending.deadline,
        controller.signal,
      );
      const url = validatedBrowserUrl(data, pending);
      pending.deadline = checkedExpiry(data.expiresAt, pending.deadline);
      process.stderr.write(
        `NetRiskScan Google sign-in\nConfirmation code: ${data.confirmationCode}\n`,
      );
      if (!(await openAuthorizationBrowser(url).catch(() => false))) {
        process.stderr.write(`Open this authorization page on a device with a browser:\n${url}\n`);
      }
      process.stderr.write(
        "Continue with Google and enter the confirmation code in the browser. Waiting for approval…\n",
      );
      pending.authorizationCode = await pollForCode(path, pending, controller.signal);
      await persist(pending);
    }
    const proof = {
      codeVerifier: pending.codeVerifier,
      authorizationCode: pending.authorizationCode,
    };
    const { data } = await post(`${path}/exchange`, proof, pending.deadline, controller.signal);
    pending.deadline = checkedExpiry(data.expiresAt, pending.deadline);
    const key = decryptKey(data, privateKey);
    await credentials.save(key);
    process.env.NETRISKSCAN_API_KEY = key;
    try {
      const acknowledgementDeadline = Math.min(pending.deadline, Date.now() + 4_000);
      await post(`${path}/acknowledge`, proof, acknowledgementDeadline, controller.signal);
      await authorizationStorage.remove();
    } catch {
      process.stderr.write(
        "Your API key is saved. The authorization transaction will expire automatically.\n",
      );
    }
    controller.signal.throwIfAborted();
    process.stdout.write(
      `\nNetRiskScan Authentication\n\nGoogle account : See signed-in account in the browser\nAccount status : Active\nAPI Key        : ${key}\n\nAPI Key saved successfully.\n\n`,
    );
    return key;
  } catch (error) {
    if (controller.signal.aborted)
      throw authError("authorization_canceled", "Google authorization was canceled.");
    if (error instanceof CredentialStoreUnavailable)
      throw authError("credential_store_unavailable", error.message);
    if (
      error instanceof CliError &&
      [
        "transaction_expired",
        "invalid_transaction_proof",
        "already_delivered",
        "key_unavailable",
      ].includes(error.code)
    ) {
      await authorizationStorage.remove().catch(() => undefined);
    }
    throw error;
  } finally {
    process.removeListener("SIGINT", cancel);
  }
}
