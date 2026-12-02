import type { Command } from "commander";
import ora from "ora";
import { renderUsageResult, renderVerboseMeta } from "../output/human.js";
import { printJson } from "../output/json.js";
import { rearmQuotaWarnings } from "../utils/quotaWarnings.js";
import { isOfficialApi, requireSession, runCommand, type CommandOptions } from "./session.js";

interface UsageOptions extends CommandOptions {
  verbose?: boolean;
}

export function registerUsageCommand(program: Command): void {
  program
    .command("usage")
    .alias("quota")
    .description("Show API usage and quota for the current monthly quota period")
    .option("--api-key <key>", "Developer API key (overrides the environment and OS store)")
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
  const session = await requireSession(options, true, "usage");
  const spinner = options.json
    ? undefined
    : ora({
        text: "Fetching usage...",
        stream: process.stderr,
        isEnabled: process.stderr.isTTY,
      });

  try {
    const { data, meta } = await session.request(
      async (client) => {
        spinner?.start();
        try {
          return await client.getUsage();
        } finally {
          spinner?.stop();
        }
      },
      { resumeMessage: "Retrying usage lookup..." },
    );

    if (options.json) {
      printJson(data);
    } else {
      renderUsageResult(data);
      if (options.verbose) {
        renderVerboseMeta(meta);
      }
    }
    if (isOfficialApi(options))
      await rearmQuotaWarnings(session.quotaWarningIdentity, data.units, data.period.start);
  } finally {
    spinner?.stop();
  }
}
