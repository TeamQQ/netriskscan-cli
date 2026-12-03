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
import { DEFAULT_BASE_URL, NetRiskScanClient } from "../client/NetRiskScanClient.js";
import { isRejectedCredential, NetRiskScanApiError } from "../client/errors.js";
import { redactApiKey } from "../client/headers.js";
import type { UsageResponse } from "../client/types.js";
import { CliError } from "../output/errors.js";
import { formatNumber } from "../output/format.js";
import {
  LOOPBACK_AUTHORIZATION_PAGE,
  openAuthorizationBrowser,
  WEB_PAGES,
} from "../utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
  isTemporaryAccessToken,
  temporaryAccess,
  type TemporaryAccess,
} from "../utils/credentials.js";
import { ExitCode } from "../utils/exitCode.js";
import { CLI_ID, getInstallationId } from "../utils/installation.js";
import { listenForAuthorization, OAUTH_TOKEN } from "./oauthCallback.js";

const AUTHORIZATION_PATH = "/v1/cli/authorization/loopback";
const AUTHORIZATION_LIFETIME_MS = 10 * 60_000;
const generateRsa = promisify(generateKeyPair);

interface AuthorizationTransaction {
  transactionId: string;
  installationId: string;
  state: string;
  codeVerifier: string;
  privateKey: string;
  deadline: number;
}

interface PendingAuthorization extends AuthorizationTransaction {
  flow: "loopback";
  operation?: AuthorizationOperation;
  authorizationCode: string;
  delivery?: JsonObject;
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

function existingKeyNotDelivered(): CliError {
  return authError(
    "installation_already_authorized",
    "NetRiskScan returned an API key ID only. To use a permanent key from another machine, run `netriskscan config set api-key`. For Google query access, run `netriskscan auth login --temporary`.",
    WEB_PAGES.keys,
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

async function pendingAuthorization(
  installationId: string,
  operation?: AuthorizationOperation,
): Promise<PendingAuthorization | undefined> {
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
        pending.flow === "loopback" &&
        pending.installationId === installationId &&
        (pending.operation === operation ||
          (pending.operation === undefined && pending.delivery?.status === "issued")) &&
        typeof pending.deadline === "number" &&
        pending.deadline > Date.now() &&
        typeof pending.transactionId === "string" &&
        CLI_ID.test(pending.transactionId) &&
        typeof pending.state === "string" &&
        OAUTH_TOKEN.test(pending.state) &&
        typeof pending.codeVerifier === "string" &&
        OAUTH_TOKEN.test(pending.codeVerifier) &&
        typeof pending.privateKey === "string" &&
        typeof pending.authorizationCode === "string" &&
        OAUTH_TOKEN.test(pending.authorizationCode)
      ) {
        return pending as PendingAuthorization;
      }
    }
  }
}

async function newTransaction(installationId: string): Promise<AuthorizationTransaction> {
  const { privateKey } = await generateRsa("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const transaction = {
    transactionId: randomUUID().replaceAll("-", ""),
    installationId,
    state: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(32).toString("base64url"),
    privateKey: privateKey.toString("base64"),
    deadline: Date.now() + AUTHORIZATION_LIFETIME_MS,
  };
  privateKey.fill(0);
  return transaction;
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
): Promise<JsonObject> {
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
      if (response.status === 204 && path.endsWith("/acknowledge")) return {};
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
    if (response?.ok && data && !path.endsWith("/acknowledge")) return data;
    const status = response?.status;
    const seconds = Number(response?.headers.get("retry-after") ?? 0);
    const backoff = Math.max(1_000, Number.isFinite(seconds) ? seconds * 1000 : 0);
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
    const apiError = data?.error as { code?: unknown; requestId?: unknown } | undefined;
    const code = apiError?.code;
    const requestId = [apiError?.requestId, response.headers.get("x-request-id")].find(
      (value): value is string => typeof value === "string" && /^req_[0-9a-f]{16,32}$/i.test(value),
    );
    const refusal = (error: CliError) =>
      new CliError(
        error.code,
        error.message,
        error.exitCode,
        error.url,
        {
          status: response.status,
          requestId,
        },
        error.details,
      );
    if (path === AUTHORIZATION_PATH && (status === 404 || status === 405 || status === 501))
      throw refusal(
        authError(
          "loopback_authorization_unavailable",
          "NetRiskScan has not enabled automatic Google authorization for the CLI.",
        ),
      );
    if (status === 410 || code === "authorization_code_expired") throw refusal(expired());
    if (status === 401)
      throw refusal(
        authError(
          "invalid_transaction_proof",
          "NetRiskScan rejected the authorization proof. Start a new authorization.",
        ),
      );
    if (code === "key_limit_reached") {
      throw refusal(
        new CliError(
          code,
          "No usable API key is available. Your account has reached its API key limit.",
          ExitCode.AuthError,
          WEB_PAGES.keys,
          undefined,
          { upgradeUrl: WEB_PAGES.plans },
        ),
      );
    }
    if (code === "installation_already_authorized") throw refusal(existingKeyNotDelivered());
    if (
      code === "already_delivered" ||
      code === "key_unavailable" ||
      code === "authorization_code_used"
    ) {
      throw refusal(
        authError(
          code,
          "This authorization cannot deliver a key. Check your local credentials and the Developer Console.",
          WEB_PAGES.keys,
        ),
      );
    }
    if (code === "account_not_active")
      throw refusal(
        authError(code, "The Developer account associated with your Google sign-in is inactive."),
      );
    if (code === "scope_not_allowed")
      throw refusal(
        authError(
          code,
          "No active API key on this account allows the requested operation.",
          WEB_PAGES.keys,
        ),
      );
    if (code === "no_active_api_key")
      throw refusal(
        authError(
          code,
          "Create an API key in the Developer Console to authorize this operation.",
          WEB_PAGES.keys,
        ),
      );
    if (status === 429 || status === 503) {
      throw refusal(
        new CliError(
          "authorization_unavailable",
          "NetRiskScan authorization is temporarily unavailable. Try again.",
          status === 429 ? ExitCode.RateLimitOrQuota : ExitCode.ApiError,
        ),
      );
    }
    throw refusal(invalidResponse());
  }
}

function validatedBrowserUrl(data: JsonObject, pending: AuthorizationTransaction): string {
  const { transactionId, state } = pending;
  const hash = `#transactionId=${transactionId}&state=${state}`;
  if (
    data.flow !== "loopback" ||
    data.transactionId !== transactionId ||
    data.browserUrl !== LOOPBACK_AUTHORIZATION_PAGE + hash ||
    "confirmationCode" in data
  ) {
    throw invalidResponse();
  }
  return data.browserUrl;
}

function decryptKey(data: JsonObject, privateKey: ReturnType<typeof createPrivateKey>): string {
  const ciphertext =
    typeof data.encryptedApiKey === "string"
      ? Buffer.from(data.encryptedApiKey, "base64")
      : undefined;
  if (
    data.encryption !== "RSA-OAEP-256" ||
    typeof data.keyId !== "string" ||
    !/^[a-f0-9]{8}$/.test(data.keyId) ||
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
      if (
        !key.startsWith(`nrs_live_${data.keyId}_`) ||
        !/^nrs_live_[A-Za-z0-9_-]+$/.test(key) ||
        key.length > 160
      )
        throw invalidResponse();
      return key;
    } finally {
      bytes.fill(0);
    }
  } catch {
    throw invalidResponse();
  }
}

async function beginAuthorization(
  installationId: string,
  signal: AbortSignal,
  { operation, machineOutput }: AuthorizeGoogleOptions,
) {
  const transaction = await newTransaction(installationId);
  signal.throwIfAborted();
  const callback = await listenForAuthorization(transaction.state);
  try {
    const { transactionId, state, codeVerifier, privateKey } = transaction;
    const data = await post(
      AUTHORIZATION_PATH,
      {
        transactionId,
        installationId,
        state,
        operation,
        redirectUri: callback.redirectUri,
        codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
        publicKey: createPublicKey(importPrivateKey(privateKey))
          .export({ type: "spki", format: "der" })
          .toString("base64"),
      },
      transaction.deadline,
      signal,
    );
    const url = validatedBrowserUrl(data, transaction);
    const deadline = checkedExpiry(data.expiresAt, transaction.deadline);
    if (!machineOutput) process.stderr.write("Opening Google sign-in in your browser...\n");
    if (await openAuthorizationBrowser(url).catch(() => false)) {
      if (!machineOutput) process.stderr.write("Waiting for authentication...\n");
    } else {
      process.stderr.write(
        `Could not open a browser automatically. Open this authorization URL in a browser on this computer:\n${url}\nWaiting for authentication...\n`,
      );
    }
    const authorizationCode = await callback.wait(deadline, signal);
    const pending: PendingAuthorization = {
      ...transaction,
      flow: "loopback",
      deadline,
      authorizationCode,
      operation,
    };
    return { pending, callback };
  } catch (error) {
    callback.finish(false);
    callback.close();
    throw error;
  }
}

function importPrivateKey(value: string) {
  const bytes = Buffer.from(value, "base64");
  try {
    return createPrivateKey({ key: bytes, type: "pkcs8", format: "der" });
  } finally {
    bytes.fill(0);
  }
}

export interface AuthorizeGoogleOptions {
  machineOutput?: boolean;
  operation?: AuthorizationOperation;
  requireStoredAccess?: boolean;
  fresh?: boolean;
}

export type AuthorizationOperation = "check" | "usage";
export type GoogleCredential = string | TemporaryAccess;

export function isUsageScopeRefusal(error: unknown): boolean {
  return (
    error instanceof NetRiskScanApiError &&
    error.status === 403 &&
    error.code === "scope_not_allowed"
  );
}

export async function verifyDeveloperCredential(
  key: string,
  signal?: AbortSignal,
  operation?: AuthorizationOperation,
): Promise<UsageResponse | undefined> {
  const client = new NetRiskScanClient({ apiKey: key, maxRetries: 0 });
  signal?.throwIfAborted();
  try {
    return (await client.getUsage({ signal })).data;
  } catch (error) {
    // The API authenticates the bearer before evaluating usage:read.
    if (operation === "usage" || !isUsageScopeRefusal(error)) throw error;
  }
}

export async function authorizeGoogle(
  options: AuthorizeGoogleOptions = {},
): Promise<GoogleCredential> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  let callback: Awaited<ReturnType<typeof listenForAuthorization>> | undefined;
  try {
    const installationId = await getInstallationId();
    let pending = options.fresh
      ? undefined
      : await pendingAuthorization(installationId, options.operation).catch((error: unknown) => {
          if (!(options.operation && error instanceof CredentialStoreUnavailable)) throw error;
          return undefined;
        });
    if (!pending) {
      const started = await beginAuthorization(installationId, controller.signal, options);
      pending = started.pending;
      callback = started.callback;
      await persist(pending).catch((error: unknown) => {
        if (!(options.operation && error instanceof CredentialStoreUnavailable)) throw error;
      });
    }
    const path = `${AUTHORIZATION_PATH}/${pending.transactionId}`;
    const proof = {
      codeVerifier: pending.codeVerifier,
      authorizationCode: pending.authorizationCode,
    };
    const data =
      pending.delivery ??
      (await post(`${path}/exchange`, proof, pending.deadline, controller.signal));
    const email = data.accountEmail;
    if (
      !(pending.delivery && email === undefined) &&
      (typeof email !== "string" ||
        email.length > 254 ||
        !/^[^\s\p{C}@]+@[^\s\p{C}@]+$/u.test(email))
    )
      throw invalidResponse();
    pending.deadline = checkedExpiry(data.expiresAt, pending.deadline);
    let credential: GoogleCredential;
    let usage: UsageResponse | undefined;
    let savedPermanent = false;
    if (data.status === "access_token") {
      const { keyId, accessToken } = data;
      if (
        !options.operation ||
        typeof keyId !== "string" ||
        !/^[a-f0-9]{8}$/.test(keyId) ||
        !isTemporaryAccessToken(accessToken) ||
        data.encryptedApiKey !== null ||
        data.encryption !== null
      )
        throw invalidResponse();
      credential = {
        accessToken,
        keyId,
        expiresAt: checkedExpiry(data.accessTokenExpiresAt, Infinity),
      };
      usage = await verifyDeveloperCredential(accessToken, controller.signal, options.operation);
      try {
        await temporaryAccess.save(credential);
      } catch (error) {
        if (options.requireStoredAccess || !(error instanceof CredentialStoreUnavailable))
          throw error;
      }
    } else if (
      data.status === "existing" &&
      data.encryptedApiKey === null &&
      data.encryption === null
    ) {
      const saved = await credentials.read();
      const keyId = data.keyId;
      if (typeof keyId !== "string" || !/^[a-f0-9]{8}$/.test(keyId)) throw invalidResponse();
      if (!saved?.key.startsWith(`nrs_live_${keyId}_`)) throw existingKeyNotDelivered();
      credential = saved.key;
      usage = await verifyDeveloperCredential(credential, controller.signal, options.operation);
    } else {
      if (data.status !== "issued" && data.status !== "existing") throw invalidResponse();
      credential = decryptKey(data, importPrivateKey(pending.privateKey));
      if (!pending.delivery) {
        // If the OS key write fails, resume from the ciphertext already delivered to this CLI.
        // Keep the journal under the Windows Credential Manager limit, including for long emails.
        const { status, keyId, encryptedApiKey, encryption, expiresAt } = data;
        pending.delivery = { status, keyId, encryptedApiKey, encryption, expiresAt };
        await persist(pending);
      }
      usage = await verifyDeveloperCredential(credential, controller.signal, options.operation);
      controller.signal.throwIfAborted();
      await credentials.save(credential, "google_oauth");
      savedPermanent = true;
    }
    const temporary = typeof credential !== "string";
    callback?.finish(true, temporary);
    try {
      const acknowledgementDeadline = Math.min(pending.deadline, Date.now() + 4_000);
      await post(`${path}/acknowledge`, proof, acknowledgementDeadline, controller.signal);
      await authorizationStorage.remove();
    } catch {
      if (!options.machineOutput)
        process.stderr.write("The authorization transaction will expire automatically.\n");
    }
    controller.signal.throwIfAborted();
    if (!options.machineOutput) {
      const lines = ["", "Authentication successful.", ""];
      if (email) lines.push(`Account: ${email}`);
      if (usage) lines.push(`Plan: ${usage.plan}`);
      if (typeof credential === "string") {
        const source = data.status === "issued" ? "Newly created API key" : "Existing API key";
        lines.push(`API key: ${redactApiKey(credential)}`, `Key source: ${source}`);
      } else {
        lines.push("Key source: Temporary access backed by an existing API key");
      }
      if (usage) {
        lines.push(
          `Monthly quota: ${formatNumber(usage.units.limit)}`,
          `Remaining quota: ${formatNumber(usage.units.remaining)}`,
        );
      }
      if (typeof credential === "string") {
        if (savedPermanent) lines.push("", "API key saved successfully.");
        lines.push("To copy your local key, run `netriskscan config get api-key --show`.");
      }
      process.stderr.write(`${lines.join("\n")}\n`);
    }
    return credential;
  } catch (error) {
    if (controller.signal.aborted)
      throw authError("authorization_canceled", "Google authorization was canceled.");
    if (error instanceof CredentialStoreUnavailable)
      throw authError("credential_store_unavailable", error.message);
    if (
      isRejectedCredential(error) ||
      (error instanceof CliError &&
        [
          "transaction_expired",
          "invalid_transaction_proof",
          "already_delivered",
          "authorization_code_used",
          "key_unavailable",
          "installation_already_authorized",
          "key_limit_reached",
          "scope_not_allowed",
          "no_active_api_key",
        ].includes(error.code))
    ) {
      await authorizationStorage.remove().catch(() => undefined);
    }
    throw error;
  } finally {
    callback?.finish(false);
    callback?.close();
    process.removeListener("SIGINT", cancel);
  }
}
