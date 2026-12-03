import type { Command } from "commander";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import {
  isMonthlyQuotaError,
  isRejectedCredential,
  NetRiskScanApiError,
} from "../client/errors.js";
import type { IpRiskResponse, QuotaInfo } from "../client/types.js";
import { isValidIp } from "../utils/ip.js";
import { runPool } from "../utils/pool.js";
import { ExitCode, exitCodeForApiErrorCode, type ExitCodeValue } from "../utils/exitCode.js";
import { printJsonLine } from "../output/jsonl.js";
import { renderBatchTable } from "../output/table.js";
import {
  CliError,
  CommandFailureError,
  commandFailure,
  credentialFailure,
  reportFailure,
  type CredentialSource,
} from "../output/errors.js";
import { warnAboutQuota } from "../utils/quotaWarnings.js";
import {
  isOfficialApi,
  quotaFailure,
  requestWithRecovery,
  requireSession,
  runCommand,
  type CommandOptions,
} from "./session.js";

const MAX_CONCURRENCY = 20;
const DEFAULT_CONCURRENCY = 5;

export interface BatchItemError {
  code: string;
  message: string;
  requestId?: string;
  status?: number;
  source?: CredentialSource;
  quota?: QuotaInfo;
  plan?: string;
  resetAt?: string;
  upgradeUrl?: string;
  action?: string;
  attempted?: false;
}

export type BatchItemResult =
  | { ip: string; ok: true; result: IpRiskResponse }
  | { ip: string; ok: false; error: BatchItemError };

interface BatchOptions extends CommandOptions {
  concurrency: string;
}

export function registerBatchCommand(program: Command): void {
  program
    .command("batch <file>")
    .description("Check multiple IP addresses (client-side batch over GET /v1/ip-risk/{ip})")
    .option("--api-key <key>", "Developer API key for this command")
    .option("--no-login", "Disable automatic Google sign-in and saved-key recovery")
    .option("--base-url <url>", "Override the API base URL (advanced)")
    .option(
      "--concurrency <n>",
      `Number of concurrent requests (default: ${DEFAULT_CONCURRENCY}, max: ${MAX_CONCURRENCY})`,
      String(DEFAULT_CONCURRENCY),
    )
    .option("--jsonl", "Output newline-delimited JSON (one object per IP)")
    .option("--timeout <ms>", "Request timeout in milliseconds", "10000")
    .option("--max-retries <n>", "Maximum automatic retries for 429/503", "3")
    .addHelpText(
      "after",
      `
Notes:
  Developer API requires a valid API Key. This command sends individual
  GET /v1/ip-risk/{ip} requests using the selected concurrency.

Input format:
  One IP per line. Blank lines and lines starting with # are ignored.

Examples:
  $ netriskscan batch ips.txt
  $ cat ips.txt | netriskscan batch -
  $ netriskscan batch ips.txt --concurrency 10 --jsonl > results.jsonl
`,
    )
    .action(async (file: string, options: BatchOptions) => {
      await runCommand(options, () => runBatch(file, options));
    });
}

async function readIps(file: string): Promise<string[]> {
  const stream = file === "-" ? process.stdin : createReadStream(file, "utf8");
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const ips: string[] = [];
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    ips.push(line);
  }
  return ips;
}

function parseConcurrency(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_CONCURRENCY;
  if (n > MAX_CONCURRENCY) {
    process.stderr.write(
      `Warning: --concurrency ${n} exceeds the safety cap of ${MAX_CONCURRENCY}; using ${MAX_CONCURRENCY}.\n` +
        "Check your NetRiskScan Developer Dashboard for your plan's concurrency limit.\n",
    );
    return MAX_CONCURRENCY;
  }
  return Math.floor(n);
}

async function runBatch(file: string, options: BatchOptions): Promise<void> {
  const ips = await readIps(file);
  if (ips.length === 0) {
    throw new CliError("empty_input", "No IP addresses found in input.", ExitCode.InvalidArgument);
  }

  let session = await requireSession(options, file !== "-");
  const concurrency = parseConcurrency(options.concurrency);
  let strongestQuota: QuotaInfo | undefined;
  let blocked: NetRiskScanApiError | undefined;
  let quotaBlock: NetRiskScanApiError | undefined;
  let rejected = new Set<BatchItemResult>();
  let otherRefusal = false;
  const runItem = async (ip: string): Promise<BatchItemResult> => {
    if (!isValidIp(ip)) {
      return {
        ip,
        ok: false,
        error: { code: "invalid_ip", message: `"${ip}" is not a valid IPv4 or IPv6 address.` },
      };
    }
    if (blocked) {
      const { action, upgradeUrl, source, status } = credentialFailure(
        blocked,
        session.source,
        session.authorized,
      ).failure.info;
      const item: BatchItemResult = {
        ip,
        ok: false,
        error: {
          code: blocked.code,
          message: "Skipped after the server refused a preceding request.",
          action,
          upgradeUrl,
          source,
          status,
          attempted: false,
        },
      };
      if (isRejectedCredential(blocked)) rejected.add(item);
      return item;
    }
    try {
      const { data, meta } = await session.client.checkIp(ip);
      if (
        meta.quota.remaining !== undefined &&
        (strongestQuota?.remaining === undefined || meta.quota.remaining < strongestQuota.remaining)
      ) {
        strongestQuota = meta.quota;
      }
      return { ip, ok: true, result: data };
    } catch (err) {
      const failure = credentialFailure(err, session.source, session.authorized).failure;
      const { code, message, requestId, action, upgradeUrl, source, status } = failure.info;
      const item: BatchItemResult = {
        ip,
        ok: false,
        error: { code, message, requestId, action, upgradeUrl, source, status },
      };
      if (err instanceof NetRiskScanApiError) {
        if (isMonthlyQuotaError(code)) {
          quotaBlock ??= err;
          blocked ??= err;
        } else if (exitCodeForApiErrorCode(code) === ExitCode.AuthError) {
          blocked ??= err;
          if (!isRejectedCredential(err)) otherRefusal = true;
        }
      }
      if (isRejectedCredential(err)) rejected.add(item);
      return item;
    }
  };
  const results = await runPool(ips, concurrency, runItem);
  let recoveryFailure: ReturnType<typeof commandFailure> | undefined;
  if (
    session.canRecover &&
    !quotaBlock &&
    !otherRefusal &&
    blocked &&
    isRejectedCredential(blocked)
  ) {
    const originalSession = session;
    const initialRefusal = blocked;
    const retryIndices = results.flatMap((item, index) => (rejected.has(item) ? [index] : []));
    try {
      await requestWithRecovery(originalSession, options, async (current) => {
        if (current === originalSession) throw initialRefusal;
        session = current;
        blocked = undefined;
        rejected = new Set();
        const retried = await runPool(retryIndices, concurrency, (index) => runItem(ips[index]));
        retryIndices.forEach((index, offset) => {
          results[index] = retried[offset];
        });
      });
    } catch (error) {
      const failure = commandFailure(error);
      if (failure.cause !== initialRefusal) recoveryFailure = failure;
    }
  }
  const failure = quotaBlock
    ? credentialFailure(
        new CommandFailureError(await quotaFailure(quotaBlock, session.client)),
        session.source,
      ).failure
    : undefined;

  if (options.jsonl) {
    for (const item of results) {
      if (failure && !item.ok && isMonthlyQuotaError(item.error.code)) {
        const { quota, plan, resetAt, upgradeUrl } = failure.info;
        Object.assign(item.error, { quota, plan, resetAt, upgradeUrl });
      }
      printJsonLine(item);
    }
  } else {
    renderBatchTable(results);
    if (failure) reportFailure(failure);
    else if (recoveryFailure) reportFailure(recoveryFailure);
    else if (blocked)
      reportFailure(credentialFailure(blocked, session.source, session.authorized).failure);
    else if (strongestQuota && isOfficialApi(options))
      await warnAboutQuota(session.quotaWarningIdentity, strongestQuota);
  }

  process.exitCode = recoveryFailure?.exitCode ?? computeBatchExitCode(results);
}

function computeBatchExitCode(results: readonly BatchItemResult[]): ExitCodeValue {
  const failures = results.filter((r): r is Extract<BatchItemResult, { ok: false }> => !r.ok);
  if (failures.length === 0) return ExitCode.Success;

  const codes = failures.map((f) => exitCodeForApiErrorCode(f.error.code));
  if (codes.includes(ExitCode.AuthError)) return ExitCode.AuthError;
  if (codes.includes(ExitCode.RateLimitOrQuota)) return ExitCode.RateLimitOrQuota;
  return ExitCode.ApiError;
}
