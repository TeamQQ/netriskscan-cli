import type { Command } from "commander";
import ora from "ora";
import type { IpRiskResponse, RiskFlagName } from "../client/types.js";
import { isValidIp } from "../utils/ip.js";
import { ExitCode, type ExitCodeValue } from "../utils/exitCode.js";
import { renderCheckResult, renderVerboseMeta } from "../output/human.js";
import { printJson } from "../output/json.js";
import { CliError, reportFailure } from "../output/errors.js";
import { warnAboutQuota } from "../utils/quotaWarnings.js";
import {
  isOfficialApi,
  offerQuotaUpgrade,
  quotaFailure,
  requireSession,
  runCommand,
  type CommandOptions,
} from "./session.js";

const KNOWN_FLAGS: readonly RiskFlagName[] = [
  "proxy",
  "vpn",
  "tor",
  "datacenter",
  "scanner",
  "abuse",
];

interface CheckOptions extends CommandOptions {
  verbose?: boolean;
  failBelow?: string;
  failOn: string[];
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerCheckCommand(program: Command): void {
  program
    .command("check <ip>")
    .description("Check IP risk and network intelligence")
    .option("--api-key <key>", "Developer API key (overrides the environment and OS store)")
    .option("--base-url <url>", "Override the API base URL (advanced)")
    .option("--json", "Output machine-readable JSON")
    .option("--verbose", "Show rate limit, quota and request id")
    .option("--debug", "Show debug information on failure")
    .option("--timeout <ms>", "Request timeout in milliseconds", "10000")
    .option("--max-retries <n>", "Maximum automatic retries for 429/503", "3")
    .option("--fail-below <index>", "Exit non-zero if risk.index is below this threshold (CI use)")
    .option(
      "--fail-on <flag>",
      "Exit non-zero if the given flag is true (repeatable): proxy, vpn, tor, datacenter, scanner, abuse",
      collect,
      [] as string[],
    )
    .addHelpText(
      "after",
      `
Examples:
  $ netriskscan check 1.1.1.1
  $ netriskscan check 1.1.1.1 --json
  $ netriskscan check 1.2.3.4 --fail-below 60
  $ netriskscan check 1.2.3.4 --fail-on tor --fail-on proxy

Notes:
  Developer API requires a valid API Key.
`,
    )
    .action(async (ip: string, options: CheckOptions) => {
      await runCommand(options, () => runCheck(ip, options));
    });
}

async function runCheck(ip: string, options: CheckOptions): Promise<void> {
  const useJson = Boolean(options.json);

  for (const flag of options.failOn) {
    if (!KNOWN_FLAGS.includes(flag as RiskFlagName)) {
      throw new CliError(
        "invalid_argument",
        `Unknown --fail-on flag "${flag}". Expected one of: ${KNOWN_FLAGS.join(", ")}`,
        ExitCode.InvalidArgument,
      );
    }
  }

  if (!isValidIp(ip)) {
    throw new CliError(
      "invalid_ip",
      `"${ip}" is not a valid IPv4 or IPv6 address.`,
      ExitCode.InvalidArgument,
    );
  }

  const session = await requireSession(options);

  const spinner = useJson
    ? undefined
    : ora({
        text: `Fetching IP risk information for ${ip}...`,
        stream: process.stderr,
        isEnabled: process.stderr.isTTY,
      });

  try {
    const { data, meta } = await session.request(
      async (client) => {
        spinner?.start();
        try {
          return await client.checkIp(ip);
        } finally {
          spinner?.stop();
        }
      },
      { resumeMessage: `Retrying IP lookup: ${ip}` },
    );

    if (useJson) {
      printJson(data);
    } else {
      renderCheckResult(ip, data);
      if (options.verbose) {
        renderVerboseMeta(meta);
      }
      if (isOfficialApi(options)) await warnAboutQuota(session.quotaWarningIdentity, meta.quota);
    }

    process.exitCode = evaluateCiPolicy(data, options);
  } catch (err) {
    const failure = await quotaFailure(err, session.client);
    reportFailure(failure, options);
    process.exitCode = failure.exitCode;
    await offerQuotaUpgrade(failure.info.code, options);
  }
}

function evaluateCiPolicy(data: IpRiskResponse, options: CheckOptions): ExitCodeValue {
  if (options.failOn.length > 0) {
    for (const flag of options.failOn) {
      if (data.flags[flag as RiskFlagName] === true) {
        return ExitCode.CiPolicyFailed;
      }
    }
  }

  if (options.failBelow !== undefined) {
    if (data.risk.index === null) {
      return ExitCode.AssessmentUnavailable;
    }
    if (data.risk.index < Number(options.failBelow)) {
      return ExitCode.CiPolicyFailed;
    }
  }

  return ExitCode.Success;
}
