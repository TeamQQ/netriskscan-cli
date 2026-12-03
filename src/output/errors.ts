import chalk from "chalk";
import {
  isRejectedCredential,
  isMonthlyQuotaError,
  NetRiskScanApiError,
  NetRiskScanNetworkError,
} from "../client/errors.js";
import type { QuotaInfo } from "../client/types.js";
import { WEB_PAGES } from "../utils/browser.js";
import { ExitCode, exitCodeForApiErrorCode, type ExitCodeValue } from "../utils/exitCode.js";
import { formatNumber, formatUtcTimestamp, row } from "./format.js";
import { printJson } from "./json.js";
import { printJsonLine } from "./jsonl.js";

export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exitCode: ExitCodeValue,
    readonly url?: string,
    readonly http?: { status: number; requestId?: string },
    readonly details?: { freeMonthlyQuota?: number; upgradeUrl?: string },
  ) {
    super(message);
  }
}

interface ErrorInfo {
  code: string;
  message: string;
  status?: number;
  requestId?: string;
  retryAfter?: number;
  quota?: QuotaInfo;
  plan?: string;
  resetAt?: string;
  upgradeUrl?: string;
  freeMonthlyQuota?: number;
  url?: string;
  action?: string;
  source?: CredentialSource;
  localConfigStatus?: "unavailable" | "invalid";
}

export type CredentialSource =
  | "argument"
  | "environment"
  | "os_credential_store"
  | "credential_file"
  | "os_temporary_access"
  | "google_oauth"
  | "recovery_input"
  | "local_configuration"
  | "none";

const SOURCE_LABELS: Record<CredentialSource, string> = {
  argument: "--api-key",
  environment: "NETRISKSCAN_API_KEY",
  os_credential_store: "Local configuration (OS credential store)",
  credential_file: "Local configuration (credential file)",
  os_temporary_access: "Local configuration (temporary Google access)",
  google_oauth: "Google OAuth",
  recovery_input: "API key entered during recovery",
  local_configuration: "Local configuration",
  none: "No credential configured",
};

export function credentialSourceLabel(source: CredentialSource): string {
  return SOURCE_LABELS[source];
}

export interface CommandFailure {
  exitCode: ExitCodeValue;
  info: ErrorInfo;
  cause: unknown;
}

export class CommandFailureError extends Error {
  constructor(readonly failure: CommandFailure) {
    super(failure.info.message);
  }

  get code(): string {
    return this.failure.info.code;
  }
}

export function credentialFailure(
  cause: unknown,
  source: CredentialSource,
  afterAuthorization = false,
): CommandFailureError {
  const failure = commandFailure(cause);
  failure.info.source = source;
  if (
    isRejectedCredential(failure.cause) ||
    failure.info.code === "invalid_api_key" ||
    (failure.info.code === "api_key_required" && source !== "none")
  ) {
    failure.info.action = afterAuthorization
      ? "Check the Developer Console or contact support with the Request ID."
      : source === "argument"
        ? "Update the --api-key argument and retry."
        : source === "environment"
          ? "Update the NETRISKSCAN_API_KEY environment variable and retry."
          : "Run netriskscan auth login --force or replace the saved key with netriskscan config set api-key.";
  }
  return new CommandFailureError(failure);
}

export function commandFailure(cause: unknown): CommandFailure {
  if (cause instanceof CommandFailureError) return cause.failure;
  if (cause instanceof NetRiskScanApiError) {
    return {
      cause,
      exitCode: exitCodeForApiErrorCode(cause.code),
      info: {
        code: cause.code,
        message: cause.message,
        status: cause.status,
        requestId: cause.requestId,
        retryAfter: cause.retryAfter,
        quota:
          cause.quota && Object.values(cause.quota).some((value) => value !== undefined)
            ? cause.quota
            : undefined,
        resetAt: cause.quotaResetAt,
        plan: cause.plan,
        upgradeUrl:
          isMonthlyQuotaError(cause.code) ||
          cause.code === "subscription_required" ||
          cause.code === "plan_not_allowed"
            ? (cause.upgradeUrl ?? WEB_PAGES.plans)
            : undefined,
        action: authenticationAction(cause.apiKeyExpired ? "api_key_expired" : cause.code),
      },
    };
  }
  if (cause instanceof NetRiskScanNetworkError) {
    return {
      cause,
      exitCode: ExitCode.ApiError,
      info: {
        code: "network_error",
        message: cause.message,
        requestId: cause.requestId,
        action: "Check your connection and the NetRiskScan service status, then retry.",
      },
    };
  }
  if (cause instanceof CliError) {
    return {
      cause,
      exitCode: cause.exitCode,
      info: {
        code: cause.code,
        message: cause.message,
        url: cause.url,
        ...cause.http,
        ...cause.details,
      },
    };
  }
  return {
    cause,
    exitCode: ExitCode.GeneralError,
    info: {
      code: "cli_error",
      message: cause instanceof Error ? cause.message : "Unexpected CLI error.",
    },
  };
}

function authenticationAction(code: string): string | undefined {
  switch (code) {
    case "api_key_required":
    case "invalid_api_key":
    case "api_key_invalid":
    case "api_key_expired":
    case "api_key_revoked":
      return "Replace the rejected key in --api-key, NETRISKSCAN_API_KEY, or netriskscan config set api-key.";
    case "api_key_disabled":
    case "account_not_active":
    case "account_deleted":
    case "account_disabled":
    case "account_suspended":
    case "account_restricted":
      return "Your account or API key is restricted. Check your account status in the Developer Console.";
    case "plan_not_allowed":
    case "subscription_required":
      return "Run npx netriskscan-cli upgrade to view available plans.";
    case "scope_not_allowed":
      return "Use an API key that grants the required scope.";
    case "rate_limit_exceeded":
      return "Wait for the rate limit to reset before retrying.";
    case "temporarily_unavailable":
      return "Check the NetRiskScan service status and retry later.";
    default:
      return undefined;
  }
}

export function reportFailure(
  failure: CommandFailure,
  options: { json?: boolean; jsonl?: boolean; debug?: boolean } = {},
): void {
  const { info, cause } = failure;
  if (options.jsonl) {
    printJsonLine({ error: info });
  } else if (options.json) {
    printJson({ error: info });
  } else if (isMonthlyQuotaError(info.code)) {
    const lines = ["", chalk.yellow("NetRiskScan Monthly Quota Reached")];
    if (info.status !== undefined) lines.push(row("Status", String(info.status)));
    lines.push(row("Code", info.code));
    if (info.source) lines.push(row("Source", credentialSourceLabel(info.source)));
    if (info.requestId) lines.push(row("Request ID", info.requestId));
    if (info.plan) lines.push(row("Current plan", info.plan));
    if (info.quota?.limit !== undefined)
      lines.push(row("Monthly limit", formatNumber(info.quota.limit)));
    if (info.quota?.used !== undefined) lines.push(row("Used", formatNumber(info.quota.used)));
    if (info.quota?.remaining !== undefined)
      lines.push(row("Remaining", formatNumber(info.quota.remaining)));
    const reset = formatUtcTimestamp(info.resetAt);
    if (reset) lines.push(row("Resets", reset));
    lines.push("", "Upgrade your plan to continue using NetRiskScan.");
    if (info.upgradeUrl) lines.push(row("Upgrade", info.upgradeUrl));
    lines.push("");
    process.stderr.write(lines.join("\n"));
  } else if (cause instanceof NetRiskScanApiError) {
    printApiError(cause, { ...options, source: info.source });
    if (info.action) process.stderr.write(`${info.action}\n`);
    if (info.upgradeUrl) process.stderr.write(`${info.upgradeUrl}\n`);
  } else if (cause instanceof NetRiskScanNetworkError) {
    printNetworkError(cause, options);
    if (info.source) process.stderr.write(`${row("Source", credentialSourceLabel(info.source))}\n`);
    if (info.requestId) process.stderr.write(`${row("Request ID", info.requestId)}\n`);
    if (info.action) process.stderr.write(`${info.action}\n`);
  } else {
    process.stderr.write(`Error: ${info.message}\n`);
    if (info.status !== undefined) {
      process.stderr.write(`${row("Code", info.code)}\n${row("Status", String(info.status))}\n`);
    }
    if (info.source) process.stderr.write(`${row("Source", credentialSourceLabel(info.source))}\n`);
    if (info.requestId) process.stderr.write(`${row("Request ID", info.requestId)}\n`);
    if (info.action) process.stderr.write(`${info.action}\n`);
    if (info.url) process.stderr.write(`${info.url}\n`);
    if (info.freeMonthlyQuota !== undefined)
      process.stderr.write(
        `Free developer allowance: ${formatNumber(info.freeMonthlyQuota)} requests/month.\n`,
      );
    if (info.upgradeUrl) process.stderr.write(`${row("Upgrade", info.upgradeUrl)}\n`);
  }
}

const LABEL_WIDTH = 11;

export function printApiError(
  err: NetRiskScanApiError,
  options: { debug?: boolean; source?: CredentialSource } = {},
): void {
  const lines = [
    "",
    chalk.red("NetRiskScan API error"),
    "",
    `${"Code".padEnd(LABEL_WIDTH)}${err.code}`,
    `${"Status".padEnd(LABEL_WIDTH)}${err.status}`,
    `${"Message".padEnd(LABEL_WIDTH)}${err.message}`,
  ];
  if (options.source)
    lines.push(`${"Source".padEnd(LABEL_WIDTH)}${credentialSourceLabel(options.source)}`);
  if (err.requestId) {
    lines.push(`${"Request ID".padEnd(LABEL_WIDTH)}${err.requestId}`);
  }
  if (err.retryAfter !== undefined) {
    lines.push(`${"Retry after".padEnd(LABEL_WIDTH)}${err.retryAfter}s`);
  }
  lines.push("");
  process.stderr.write(`${lines.join("\n")}\n`);

  if (options.debug && err.stack) {
    process.stderr.write(`${err.stack}\n`);
  }
}

export function printNetworkError(
  err: NetRiskScanNetworkError,
  options: { debug?: boolean } = {},
): void {
  process.stderr.write(`\n${chalk.red("NetRiskScan request failed")}\n\n${err.message}\n\n`);
  if (options.debug && err.stack) {
    process.stderr.write(`${err.stack}\n`);
  }
}
