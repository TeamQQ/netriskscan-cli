import { createInterface } from "node:readline/promises";
import { DEFAULT_BASE_URL, NetRiskScanClient } from "../client/NetRiskScanClient.js";
import {
  isAccountRestrictedError,
  isMonthlyQuotaError,
  isRecoverableAuthError,
  NetRiskScanApiError,
} from "../client/errors.js";
import { commandFailure, reportFailure, CliError } from "../output/errors.js";
import { isInteractive, openBrowser, WEB_PAGES } from "../utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
  temporaryAccess,
} from "../utils/credentials.js";
import { resolveBaseUrl } from "../utils/env.js";
import { ExitCode } from "../utils/exitCode.js";
import { authorizeGoogle, type AuthorizationOperation } from "./googleAuthorization.js";

export type AuthState =
  | "Unauthenticated"
  | "Authenticating"
  | "Authenticated"
  | "CredentialInvalid"
  | "AuthenticationCancelled"
  | "AuthenticationTimeout"
  | "AuthenticationFailed"
  | "QuotaExceeded"
  | "AccountRestricted";

export type KeySource = "argument" | "environment" | "os_credential_store" | "os_temporary_access" | "oauth_recovery";

export interface SessionRequestContext {
  resumeMessage?: string;
}

export interface CommandOptions {
  apiKey?: string;
  baseUrl?: string;
  json?: boolean;
  jsonl?: boolean;
  debug?: boolean;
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

export function suppliedKey(
  cliValue?: string,
): { key: string; source: "argument" | "environment" } | undefined {
  if (cliValue !== undefined) return { key: validateKey(cliValue), source: "argument" };
  const key = process.env.NETRISKSCAN_API_KEY;
  return key ? { key: validateKey(key), source: "environment" } : undefined;
}

export function validateKey(key: string): string {
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(key)) {
    throw new CliError(
      "invalid_api_key",
      "The API key is empty or has invalid characters.",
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
  return new NetRiskScanClient({
    apiKey: validateKey(key),
    baseUrl: resolveBaseUrl(options.baseUrl),
    timeout: options.timeout === undefined ? undefined : Number(options.timeout),
    maxRetries: options.maxRetries === undefined ? undefined : Number(options.maxRetries),
  });
}

function failureAuthState(error: unknown): AuthState {
  if (error instanceof CliError) {
    if (error.code === "authorization_canceled") return "AuthenticationCancelled";
    if (error.code === "transaction_expired") return "AuthenticationTimeout";
    if (isAccountRestrictedError(error.code)) return "AccountRestricted";
  }
  return "AuthenticationFailed";
}

export async function readLocalCredential(): Promise<{ key: string; keyId?: string } | null> {
  const temporary = await readTemporaryCredential();
  if (temporary) return temporary;
  const key = await credentials.read();
  return key ? { key } : null;
}

async function readTemporaryCredential(): Promise<{ key: string; keyId: string } | null> {
  const access = await temporaryAccess.read();
  return access ? { key: access.accessToken, keyId: access.keyId } : null;
}

export async function requireSession(
  options: CommandOptions,
  setup = true,
  authorizationOperation: AuthorizationOperation = "check",
) {
  const supplied = suppliedKey(options.apiKey);
  const official = isOfficialApi(options);
  let key = supplied?.key;
  let temporaryKeyId: string | undefined;
  let keySource: KeySource | undefined = supplied?.source;
  let storeUnavailable = false;
  if (!key && official) {
    try {
      const stored = await readLocalCredential();
      key = stored?.key;
      temporaryKeyId = stored?.keyId;
      if (key) keySource = temporaryKeyId ? "os_temporary_access" : "os_credential_store";
    } catch (error) {
      if (!(error instanceof CredentialStoreUnavailable)) throw error;
      storeUnavailable = true;
    }
  }
  const mayAuthorize = official && setup && isInteractive();
  const machineOutput = Boolean(options.json || options.jsonl);
  let state: AuthState = key ? "Authenticated" : "Unauthenticated";
  let authorizedInitially = false;

  if (!key && mayAuthorize) {
    state = "Authenticating";
    try {
      const authorized = await authorizeGoogle({ machineOutput, operation: authorizationOperation });
      key = typeof authorized === "string" ? authorized : authorized.accessToken;
      if (typeof authorized !== "string") temporaryKeyId = authorized.keyId;
      process.stderr.write("Authentication completed. Resuming previous request…\n");
      keySource = "oauth_recovery";
      state = "Authenticated";
      authorizedInitially = true;
    } catch (error) {
      state = failureAuthState(error);
      throw error;
    }
  }

  if (!key || !keySource) {
    const storeMessage = storeUnavailable ? " The OS credential store is unavailable." : "";
    throw new CliError(
      "api_key_required",
      "Developer API requires a valid API key. Set NETRISKSCAN_API_KEY or use --api-key." +
        storeMessage,
      ExitCode.AuthError,
      official ? WEB_PAGES.keys : undefined,
    );
  }

  let selectedKey = key;
  let selectedSource: KeySource = keySource;
  let client = createClient(key, options);
  let savedFallback: ReturnType<typeof readLocalCredential> | undefined;
  let temporaryFallback: ReturnType<typeof readTemporaryCredential> | undefined;
  let recoveryAttempted = false;
  let replacement: Promise<NetRiskScanClient> | undefined;

  return {
    get state(): AuthState {
      return state;
    },
    get key() {
      return selectedKey;
    },
    get keySource(): KeySource {
      return selectedSource;
    },
    get quotaWarningIdentity() {
      return temporaryKeyId ? `cli-key:${temporaryKeyId}` : selectedKey;
    },
    get client() {
      return client;
    },
    async request<T>(
      operation: (activeClient: NetRiskScanClient) => Promise<T>,
      context?: SessionRequestContext,
    ): Promise<T> {
      if (replacement) return operation(await replacement);
      const attemptedClient = client;
      try {
        return await operation(attemptedClient);
      } catch (error) {
        if (!(error instanceof NetRiskScanApiError)) throw error;
        if (isMonthlyQuotaError(error.code)) {
          state = "QuotaExceeded";
          throw error;
        }
        const cachedAccessRejected = selectedSource === "os_temporary_access" &&
          error.status === 403 && (error.code === "scope_not_allowed" || error.code === "api_key_disabled");
        if (!cachedAccessRejected && !error.apiKeyExpired && isAccountRestrictedError(error.code)) {
          state = "AccountRestricted";
          throw error;
        }
        if (!cachedAccessRejected && !error.apiKeyExpired && !isRecoverableAuthError(error.status, error.code)) {
          throw error;
        }
        if (replacement) {
          return operation(await replacement);
        }
        if (attemptedClient !== client) return this.request(operation, context);
        state = "CredentialInvalid";
        if (
          !mayAuthorize ||
          authorizedInitially ||
          recoveryAttempted ||
          selectedSource === "argument"
        ) {
          throw error;
        }
        if (selectedSource === "environment" || selectedSource === "os_credential_store") {
          const ignoreUnavailableStore = (storeError: unknown) => {
            if (!(storeError instanceof CredentialStoreUnavailable)) throw storeError;
            return null;
          };
          const saved = selectedSource === "environment"
            ? await (savedFallback ??= readLocalCredential().catch(ignoreUnavailableStore))
            : await (temporaryFallback ??= readTemporaryCredential().catch(ignoreUnavailableStore));
          if (replacement || attemptedClient !== client) return this.request(operation, context);
          if (saved && saved.key !== selectedKey) {
            client = createClient(saved.key, options);
            selectedKey = saved.key;
            temporaryKeyId = saved.keyId;
            selectedSource = saved.keyId ? "os_temporary_access" : "os_credential_store";
            state = "Authenticated";
            if (supplied?.source === "environment") {
              process.stderr.write(saved.keyId
                ? "NETRISKSCAN_API_KEY is invalid or expired. Trying saved temporary access.\n"
                : "NETRISKSCAN_API_KEY in your environment is invalid or expired. Trying the saved API key.\n");
            }
            return this.request(operation, context);
          }
        }
        replacement ??= (async () => {
          recoveryAttempted = true;
          state = "Authenticating";
          try {
            if (selectedSource === "os_credential_store") {
              try {
                await credentials.remove();
              } catch {
                // Best-effort cleanup of the invalid stored key before re-authenticating.
              }
            }
            try {
              await authorizationStorage.remove();
            } catch {
              // Best-effort cleanup of any stale pending authorization.
            }
            if (selectedSource === "environment") {
              process.stderr.write(
                "\nThe NetRiskScan API key in NETRISKSCAN_API_KEY is no longer valid.\n\n",
              );
            } else if (error.apiKeyExpired || error.code === "api_key_expired") {
              process.stderr.write("\nYour saved NetRiskScan API key has expired.\n\n");
            } else {
              process.stderr.write("\nYour saved NetRiskScan API key is no longer valid.\n\n");
            }
            const authorized = await authorizeGoogle({ machineOutput, operation: authorizationOperation });
            const newKey = typeof authorized === "string" ? authorized : authorized.accessToken;
            if (typeof authorized !== "string") temporaryKeyId = authorized.keyId;
            state = "Authenticated";
            selectedKey = newKey;
            selectedSource = "oauth_recovery";
            client = createClient(newKey, options);
            if (supplied?.source === "environment") {
              process.stderr.write(
                temporaryKeyId
                  ? "Unset or update NETRISKSCAN_API_KEY to avoid retrying the stale key on future commands.\n"
                  : "NETRISKSCAN_API_KEY in your environment is invalid or expired. Unset or update it so future commands use the newly saved key.\n",
              );
            }
            process.stderr.write(`\n${context?.resumeMessage ?? "Resuming previous request…"}\n\n`);
            return client;
          } catch (recoveryError) {
            state = failureAuthState(recoveryError);
            throw recoveryError;
          }
        })();
        return operation(await replacement);
      }
    },
  };
}

export async function loginInteractively(options: CommandOptions): Promise<void> {
  if (!isOfficialApi(options) || !isInteractive(options.json)) {
    throw new CliError(
      "interactive_terminal_required",
      "Google sign-in requires an interactive terminal and the official NetRiskScan API.",
      ExitCode.AuthError,
      WEB_PAGES.keys,
    );
  }
  await authorizeGoogle({ machineOutput: Boolean(options.json), operation: "check", requireStoredAccess: true });
}

/** Consult usage only after the server has refused a risk request for monthly exhaustion. */
export async function quotaFailure(error: unknown, client: NetRiskScanClient) {
  const failure = commandFailure(error);
  if (!(error instanceof NetRiskScanApiError) || !isMonthlyQuotaError(error.code)) return failure;
  try {
    const { data } = await client.getUsage();
    failure.info.plan = data.plan;
    failure.info.quota = {
      limit: error.quota?.limit ?? data.units.limit,
      used: error.quota?.used ?? data.units.used,
      remaining: error.quota?.remaining ?? data.units.remaining,
    };
    failure.info.resetAt = error.quotaResetAt ?? data.period.end;
  } catch {
    // The risk key may lack usage:read. Keep the original refusal and its headers.
  }
  return failure;
}
export async function offerQuotaUpgrade(code: string, options: CommandOptions): Promise<void> {
  if (
    !isMonthlyQuotaError(code) ||
    !isOfficialApi(options) ||
    !isInteractive(options.json || options.jsonl)
  )
    return;
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  input.once("close", () => controller.abort());
  try {
    const answer = (
      await input.question("Would you like to view available plans? [Y/n] ", {
        signal: controller.signal,
      })
    )
      .trim()
      .toLowerCase();
    if ((answer === "" || answer === "y" || answer === "yes") && !(await openBrowser("plans"))) {
      process.stderr.write(`Open ${WEB_PAGES.plans} in your browser.\n`);
    }
  } catch {
    // Closing the terminal or canceling the prompt leaves the quota failure intact.
  } finally {
    input.close();
  }
}
