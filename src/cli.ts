#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { registerCheckCommand } from "./commands/check.js";
import { registerUsageCommand } from "./commands/usage.js";
import { registerBatchCommand } from "./commands/batch.js";
import { registerAuthCommand } from "./commands/auth.js";
import { registerBillingCommands } from "./commands/billing.js";
import { ExitCode } from "./utils/exitCode.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
  version: string;
};

const program = new Command();

program
  .name("netriskscan")
  .description(
    "Query IP risk and network intelligence, manage your API key, and view developer quota.",
  )
  .version(pkg.version, "-V, --version", "Show the CLI version")
  .addHelpText(
    "after",
    `
Examples:
  $ netriskscan check 1.1.1.1
  $ netriskscan check 1.1.1.1 --json
  $ netriskscan quota
  $ netriskscan batch ips.txt --jsonl
  $ netriskscan auth status
  $ netriskscan auth key
  $ netriskscan upgrade

Developer API requires a valid API Key. Credentials are resolved from
--api-key, NETRISKSCAN_API_KEY, then the OS credential store.
Without a key, an interactive query opens the NetRiskScan Google authorization
page. Enter the confirmation code in your browser to authorize the CLI.
The CLI saves the API key in the OS credential store and resumes the query.

Environment variables:
  NETRISKSCAN_API_KEY      Supply a Developer API key from a secret manager in CI.

NetRiskScan provides diagnostic network intelligence. Results should not be
treated as proof of malicious activity or used as the sole basis for legal,
employment, credit, identity, or other high-impact decisions.

Learn more: https://github.com/TeamQQ/netriskscan-cli
`,
  );

registerCheckCommand(program);
registerUsageCommand(program);
registerBatchCommand(program);
registerAuthCommand(program);
registerBillingCommands(program);

program.exitOverride();

try {
  await program.parseAsync(process.argv);
} catch (err) {
  if (err instanceof CommanderError) {
    if (err.code === "commander.helpDisplayed" || err.code === "commander.version") {
      process.exitCode = ExitCode.Success;
    } else {
      process.exitCode = ExitCode.InvalidArgument;
    }
  } else {
    process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = ExitCode.GeneralError;
  }
}
