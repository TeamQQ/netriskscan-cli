import { createInterface } from "node:readline/promises";
import { DEFAULT_BASE_URL, NetRiskScanClient } from "../client/NetRiskScanClient.js";
import { isMonthlyQuotaError, NetRiskScanApiError } from "../client/errors.js";
import { commandFailure, reportFailure, CliError } from "../output/errors.js";
import { isInteractive, openBrowser, WEB_PAGES } from "../utils/browser.js";
import { credentials, CredentialStoreUnavailable } from "../utils/credentials.js";
import { resolveBaseUrl } from "../utils/env.js";
import { ExitCode } from "../utils/exitCode.js";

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

export async function requireSession(options: CommandOptions, setup = true) {
  const supplied = suppliedKey(options.apiKey);
  const official = isOfficialApi(options);
  let key = supplied?.key;
  let storeUnavailable = false;
  if (!key && official) {
    try {
      key = (await credentials.read()) ?? undefined;
    } catch (error) {
      if (!(error instanceof CredentialStoreUnavailable)) throw error;
      storeUnavailable = true;
    }
  }
  if (!key) {
    const url = official ? WEB_PAGES.keys : undefined;
    const opened =
      official &&
      setup &&
      isInteractive(options.json || options.jsonl) &&
      (await openBrowser("keys"));
    const message = opened
      ? "The Developer Console opened. Continue with Google, create an API key, then use auth save or NETRISKSCAN_API_KEY and rerun your command."
      : "Developer API requires a valid API key. Set NETRISKSCAN_API_KEY or use --api-key.";
    const storeMessage = storeUnavailable ? " The OS credential store is unavailable." : "";
    throw new CliError(
      opened ? "auth_setup_required" : "api_key_required",
      message + storeMessage,
      ExitCode.AuthError,
      url,
    );
  }
  return { key, client: createClient(key, options) };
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
