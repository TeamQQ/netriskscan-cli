import { DEFAULT_BASE_URL, NetRiskScanClient } from "../client/NetRiskScanClient.js";
import { isMonthlyQuotaError, NetRiskScanApiError } from "../client/errors.js";
import { commandFailure, reportFailure, CliError } from "../output/errors.js";
import { canAuthorizeInBrowser, WEB_PAGES } from "../utils/browser.js";
import { credentials, isKeySyntax, temporaryAccess } from "../utils/credentials.js";
import { resolveBaseUrl } from "../utils/env.js";
import { ExitCode } from "../utils/exitCode.js";
import { authorizeGoogle } from "./googleAuthorization.js";

export interface ResolvedKey {
  key: string;
  source:
    "argument" | "environment" | "os_credential_store" | "credential_file" | "os_temporary_access";
  keyId?: string;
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

export async function resolveApiKey(options: CommandOptions): Promise<ResolvedKey | null> {
  if (options.apiKey !== undefined) return { key: options.apiKey, source: "argument" };
  const environmentKey = process.env.NETRISKSCAN_API_KEY;
  if (environmentKey !== undefined) return { key: environmentKey, source: "environment" };
  // Keep persistent keys and automatic sign-in restricted to the official API.
  if (!isOfficialApi(options)) return null;
  const saved = await credentials.read();
  if (saved) return { key: saved.key, source: saved.storage };
  const access = await temporaryAccess.read();
  return access
    ? { key: access.accessToken, source: "os_temporary_access", keyId: access.keyId }
    : null;
}

export function mayAuthorize(options: CommandOptions): boolean {
  return options.login !== false && isOfficialApi(options) && canAuthorizeInBrowser();
}

export function missingKey(options: CommandOptions): CliError {
  return new CliError(
    "api_key_required",
    "Developer API requires an API key. Set NETRISKSCAN_API_KEY, pass --api-key, or run netriskscan config set api-key.",
    ExitCode.AuthError,
    isOfficialApi(options) ? WEB_PAGES.keys : undefined,
  );
}

export async function requireSession(options: CommandOptions, allowLogin = true) {
  const selected = await resolveApiKey(options);
  if (selected) {
    return {
      client: createClient(selected.key, options),
      quotaWarningIdentity: selected.keyId ? `cli-key:${selected.keyId}` : selected.key,
    };
  }
  if (!allowLogin || !mayAuthorize(options)) throw missingKey(options);

  const authorized = await authorizeGoogle({
    machineOutput: Boolean(options.json || options.jsonl),
  });
  const key = typeof authorized === "string" ? authorized : authorized.accessToken;
  process.stderr.write("Authentication completed. Resuming previous request…\n");
  return {
    client: createClient(key, options),
    quotaWarningIdentity: typeof authorized === "string" ? key : `cli-key:${authorized.keyId}`,
  };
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
