import type { Command } from "commander";
import ora from "ora";
import { renderUsageResult, renderVerboseMeta } from "../output/human.js";
import { printJson } from "../output/json.js";
import { rearmQuotaWarnings } from "../utils/quotaWarnings.js";
import {
  isOfficialApi,
  requestWithRecovery,
  requireSession,
  runCommand,
  type CommandOptions,
} from "./session.js";

interface UsageOptions extends CommandOptions {
  verbose?: boolean;
}

export function registerUsageCommand(program: Command): void {
  program
    .command("usage")
    .alias("quota")
    .description("Show API usage and quota for the current monthly quota period")
    .option("--api-key <key>", "Developer API key for this command")
    .option("--no-login", "Disable automatic Google sign-in and saved-key recovery")
    .option("--base-url <url>", "Override the API base URL (advanced)")
    .option("--json", "Output machine-readable JSON")
    .option("--verbose", "Show rate limit and request id")
    .option("--debug", "Show debug information on failure")
    .option("--timeout <ms>", "Request timeout in milliseconds", "10000")
    .option("--max-retries <n>", "Maximum automatic retries for 429/503", "3")
    .addHelpText(
      "after",
      `
Notes:
  Requires a Developer API key with the usage:read scope.
`,
    )
    .action(async (options: UsageOptions) => {
      await runCommand(options, () => runUsage(options));
    });
}

async function runUsage(options: UsageOptions): Promise<void> {
  const initialSession = await requireSession(options, true, "usage");
  const spinner = options.json
    ? undefined
    : ora({
        text: "Fetching usage...",
        stream: process.stderr,
        isEnabled: process.stderr.isTTY,
      });

  const {
    value: { data, meta },
    session,
  } = await requestWithRecovery(
    initialSession,
    options,
    async ({ client }) => {
      spinner?.start();
      try {
        return await client.getUsage();
      } finally {
        spinner?.stop();
      }
    },
    "usage",
  );
  if (options.json) {
    printJson(data);
  } else {
    renderUsageResult(data, meta.upgradeUrl);
    if (options.verbose) renderVerboseMeta(meta);
  }
  if (isOfficialApi(options)) {
    await rearmQuotaWarnings(session.quotaWarningIdentity, data.units, data.period.start);
  }
}
