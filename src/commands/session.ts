import { DEFAULT_BASE_URL, NetRiskScanClient } from "../client/NetRiskScanClient.js";
import {
  isMonthlyQuotaError,
  isRejectedCredential,
  NetRiskScanApiError,
} from "../client/errors.js";
import {
  commandFailure,
  credentialFailure,
  credentialSourceLabel,
  reportFailure,
  CliError,
  type CredentialSource,
} from "../output/errors.js";
import { canAuthorizeInBrowser, WEB_PAGES } from "../utils/browser.js";
import {
  credentials,
  isKeySyntax,
  isTemporaryAccessToken,
  temporaryAccess,
} from "../utils/credentials.js";
import { resolveBaseUrl } from "../utils/env.js";
import { ExitCode } from "../utils/exitCode.js";
import {
  authorizeGoogle,
  verifyDeveloperCredential,
  type AuthorizationOperation,
  type GoogleCredential,
} from "./googleAuthorization.js";
import { chooseRecovery, promptForKey } from "./credentialInput.js";

export interface ResolvedKey {
  key: string;
  source: CredentialSource;
  explicitlyProvided: boolean;
  savedByGoogle: boolean | "unknown";
  keyId?: string;
}

interface KeyResolution {
  selected: ResolvedKey | null;
  localConfigStatus: "not_read" | "missing" | "read";
  canRecover: boolean;
}

interface Session {
  client: NetRiskScanClient;
  source: CredentialSource;
  quotaWarningIdentity: string;
  canRecover: boolean;
  authorized: boolean;
}

export interface CommandOptions {
  apiKey?: string;
  baseUrl?: string;
  json?: boolean;
  jsonl?: boolean;
  debug?: boolean;
  login?: boolean;
  timeout?: string;
  maxRetries?: string;
}

export async function runCommand(
  options: CommandOptions,
  action: () => Promise<void>,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    const failure = commandFailure(error);
    reportFailure(failure, options);
    process.exitCode = failure.exitCode;
  }
}

export function validateKey(key: string): string {
  if (!isKeySyntax(key)) {
    throw new CliError(
      "invalid_api_key",
      "The API key is empty, too long, or has invalid characters. Check your configured key.",
      ExitCode.AuthError,
    );
  }
  return key;
}

export function isOfficialApi(options: CommandOptions): boolean {
  const baseUrl = resolveBaseUrl(options.baseUrl) ?? DEFAULT_BASE_URL;
  return baseUrl.replace(/\/+$/, "") === DEFAULT_BASE_URL;
}

export function createClient(key: string, options: CommandOptions): NetRiskScanClient {
  const apiKey = validateKey(key);
  const baseUrl = resolveBaseUrl(options.baseUrl);
  if (baseUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw invalidBaseUrl();
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[?#]/.test(baseUrl) ||
      (apiKey.length >= 16 && baseUrl.includes(apiKey))
    ) {
      throw invalidBaseUrl();
    }
  }
  return new NetRiskScanClient({
    apiKey,
    baseUrl,
    timeout: options.timeout === undefined ? undefined : Number(options.timeout),
    maxRetries: options.maxRetries === undefined ? undefined : Number(options.maxRetries),
  });
}

function invalidBaseUrl(): CliError {
  return new CliError(
    "invalid_base_url",
    "The API base URL must be an HTTP(S) URL without credentials, query parameters or a fragment.",
    ExitCode.InvalidArgument,
  );
}

export async function resolveApiKey(options: CommandOptions): Promise<KeyResolution> {
  const environmentKey = process.env.NETRISKSCAN_API_KEY;
  const explicitKey = options.apiKey ?? environmentKey;
  if (explicitKey !== undefined) {
    return {
      selected: {
        key: explicitKey,
        source: options.apiKey !== undefined ? "argument" : "environment",
        explicitlyProvided: true,
        savedByGoogle: false,
      },
      localConfigStatus: "not_read",
      canRecover: false,
    };
  }
  // Keep persistent keys and automatic sign-in restricted to the official API.
  if (!isOfficialApi(options)) {
    return { selected: null, localConfigStatus: "not_read", canRecover: false };
  }
  let selected: ResolvedKey | null = null;
  try {
    const saved = await credentials.read();
    if (saved) {
      selected = {
        key: saved.key,
        source: saved.storage,
        explicitlyProvided: false,
        savedByGoogle: saved.origin === undefined ? "unknown" : saved.origin === "google_oauth",
      };
    } else {
      const access = await temporaryAccess.read();
      if (access) {
        selected = {
          key: access.accessToken,
          source: "os_temporary_access",
          explicitlyProvided: false,
          savedByGoogle: true,
          keyId: access.keyId,
        };
      }
    }
  } catch (error) {
    const failure = credentialFailure(error, "local_configuration");
    failure.failure.info.localConfigStatus =
      failure.code === "credential_store_unavailable" ? "unavailable" : "invalid";
    throw failure;
  }
  return {
    selected,
    localConfigStatus: selected ? "read" : "missing",
    canRecover: Boolean(selected && !options.json && !options.jsonl && mayAuthorize(options)),
  };
}

export function mayAuthorize(options: CommandOptions): boolean {
  return options.login !== false && isOfficialApi(options) && canAuthorizeInBrowser();
}

export function missingKey(options: CommandOptions): CliError {
  const official = isOfficialApi(options);
  return new CliError(
    "api_key_required",
    "NetRiskScan API key required. Set NETRISKSCAN_API_KEY, pass --api-key, or run netriskscan config set api-key.",
    ExitCode.AuthError,
    official ? WEB_PAGES.register : undefined,
    undefined,
    official ? { freeMonthlyQuota: 5000 } : undefined,
  );
}

function makeSession(
  selected: ResolvedKey,
  options: CommandOptions,
  canRecover = false,
  authorized = false,
): Session {
  try {
    return {
      client: createClient(selected.key, options),
      source: selected.source,
      quotaWarningIdentity: selected.keyId ? `cli-key:${selected.keyId}` : selected.key,
      canRecover: canRecover && !selected.explicitlyProvided,
      authorized,
    };
  } catch (error) {
    throw credentialFailure(error, selected.source, authorized);
  }
}

function resumeSession(
  credential: GoogleCredential,
  source: "google_oauth" | "recovery_input",
  options: CommandOptions,
): Session {
  const session = makeSession(
    {
      key: typeof credential === "string" ? credential : credential.accessToken,
      keyId: typeof credential === "string" ? undefined : credential.keyId,
      source,
      explicitlyProvided: false,
      savedByGoogle: source === "google_oauth",
    },
    options,
    false,
    true,
  );
  if (!options.json && !options.jsonl)
    process.stderr.write("Authentication completed. Resuming previous request…\n");
  return session;
}

export async function requireSession(
  options: CommandOptions,
  allowLogin = true,
  operation: AuthorizationOperation = "check",
): Promise<Session> {
  const { selected, canRecover } = await resolveApiKey(options);
  if (selected) return makeSession(selected, options, allowLogin && canRecover);
  if (!allowLogin || !mayAuthorize(options)) throw credentialFailure(missingKey(options), "none");

  const machineOutput = Boolean(options.json || options.jsonl);
  const choice = machineOutput ? "google" : await chooseRecovery();
  if (choice === "exit") throw credentialFailure(missingKey(options), "none");
  return authenticateSession(choice, options, operation);
}

async function authenticateSession(
  choice: "google" | "key",
  options: CommandOptions,
  operation: AuthorizationOperation,
): Promise<Session> {
  const source = choice === "google" ? "google_oauth" : "recovery_input";
  try {
    if (choice === "google") {
      const credential = await authorizeGoogle({
        machineOutput: Boolean(options.json || options.jsonl),
        operation,
      });
      return resumeSession(credential, source, options);
    }

    const key = validateKey(await promptForKey());
    if (isTemporaryAccessToken(key)) {
      throw new CliError(
        "invalid_api_key",
        "Enter a permanent Developer API key.",
        ExitCode.AuthError,
      );
    }
    await verifyDeveloperCredential(key);
    await credentials.save(key);
    return resumeSession(key, source, options);
  } catch (error) {
    throw credentialFailure(error, source, true);
  }
}

export async function requestWithRecovery<T>(
  session: Session,
  options: CommandOptions,
  request: (session: Session) => Promise<T>,
  operation: AuthorizationOperation = "check",
): Promise<{ value: T; session: Session }> {
  try {
    return { value: await request(session), session };
  } catch (error) {
    const original = credentialFailure(error, session.source, session.authorized);
    if (!session.canRecover || !isRejectedCredential(original.failure.cause)) throw original;
    const choice = await chooseRecovery(credentialSourceLabel(session.source));
    if (choice === "exit") throw original;

    const recovered = await authenticateSession(choice, options, operation);
    try {
      return { value: await request(recovered), session: recovered };
    } catch (replacementError) {
      throw credentialFailure(replacementError, recovered.source, true);
    }
  }
}

/** Consult usage only after the server has refused a risk request for monthly exhaustion. */
export async function quotaFailure(error: unknown, client: NetRiskScanClient) {
  const failure = commandFailure(error);
  if (!(error instanceof NetRiskScanApiError) || !isMonthlyQuotaError(error.code)) return failure;
  if (
    error.plan &&
    error.quota?.limit !== undefined &&
    error.quota.used !== undefined &&
    error.quota.remaining !== undefined &&
    error.quotaResetAt &&
    error.upgradeUrl
  )
    return failure;
  try {
    const { data, meta } = await client.getUsage();
    failure.info.plan ??= data.plan;
    failure.info.quota = {
      limit: error.quota?.limit ?? data.units.limit,
      used: error.quota?.used ?? data.units.used,
      remaining: error.quota?.remaining ?? data.units.remaining,
    };
    failure.info.resetAt ??= data.period.end;
    failure.info.upgradeUrl = error.upgradeUrl ?? meta.upgradeUrl ?? failure.info.upgradeUrl;
  } catch {
    // The risk key may lack usage:read. Keep the original refusal and its headers.
  }
  return failure;
}
