import chalk from "chalk";
import {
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
  url?: string;
  action?: string;
}

export interface CommandFailure {
  exitCode: ExitCodeValue;
  info: ErrorInfo;
  cause: unknown;
}

export function commandFailure(cause: unknown): CommandFailure {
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
        upgradeUrl:
          isMonthlyQuotaError(cause.code) ||
          cause.code === "subscription_required" ||
          cause.code === "plan_not_allowed"
            ? WEB_PAGES.plans
            : undefined,
        action: authenticationAction(cause.apiKeyExpired ? "api_key_expired" : cause.code),
      },
    };
  }
  if (cause instanceof NetRiskScanNetworkError) {
    return {
      cause,
      exitCode: ExitCode.ApiError,
      info: { code: "network_error", message: cause.message, requestId: cause.requestId },
    };
  }
  if (cause instanceof CliError) {
    return {
      cause,
      exitCode: cause.exitCode,
      info: { code: cause.code, message: cause.message, url: cause.url },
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
    const lines = ["", chalk.yellow("Monthly API quota exceeded.")];
    if (info.plan) lines.push(row("Current plan", info.plan));
    if (info.quota?.limit !== undefined)
      lines.push(row("Monthly limit", formatNumber(info.quota.limit)));
    if (info.quota?.used !== undefined) lines.push(row("Used", formatNumber(info.quota.used)));
    if (info.quota?.remaining !== undefined)
      lines.push(row("Remaining", formatNumber(info.quota.remaining)));
    const reset = formatUtcTimestamp(info.resetAt);
    if (reset) lines.push(row("Resets", reset));
    lines.push("", "For more quota, run npx netriskscan-cli upgrade", info.upgradeUrl ?? "", "");
    process.stderr.write(lines.join("\n"));
  } else if (cause instanceof NetRiskScanApiError) {
    printApiError(cause, options);
    if (info.action) process.stderr.write(`${info.action}\n`);
    if (info.upgradeUrl) process.stderr.write(`${info.upgradeUrl}\n`);
  } else if (cause instanceof NetRiskScanNetworkError) {
    printNetworkError(cause, options);
  } else {
    process.stderr.write(`Error: ${info.message}\n`);
    if (info.url) process.stderr.write(`${info.url}\n`);
  }
}

const LABEL_WIDTH = 11;

export function printApiError(err: NetRiskScanApiError, options: { debug?: boolean } = {}): void {
  const lines = [
    "",
    chalk.red("NetRiskScan API error"),
    "",
    `${"Code".padEnd(LABEL_WIDTH)}${err.code}`,
    `${"Status".padEnd(LABEL_WIDTH)}${err.status}`,
    `${"Message".padEnd(LABEL_WIDTH)}${err.message}`,
  ];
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
