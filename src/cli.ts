#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { registerCheckCommand } from "./commands/check.js";
import { registerUsageCommand } from "./commands/usage.js";
import { registerBatchCommand } from "./commands/batch.js";
import { registerAuthCommand, registerConfigCommand } from "./commands/auth.js";
import { registerBillingCommands } from "./commands/billing.js";
import { ExitCode } from "./utils/exitCode.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
  version: string;
};

const program = new Command();
program.exitOverride();
program.configureOutput({
  // The parser can echo arbitrary user input in diagnostics.
  outputError: (_message, write) => write("Invalid command arguments. Run netriskscan --help.\n"),
});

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
  $ netriskscan auth login --force
  $ netriskscan config set api-key --stdin
  $ netriskscan config get api-key
  $ netriskscan config get api-key --show
  $ netriskscan config unset api-key
  $ netriskscan upgrade

Developer API credentials are selected in this order: --api-key,
NETRISKSCAN_API_KEY, then the local credential. In a desktop terminal, a missing
or rejected saved key opens the authentication menu. Choose Google sign-in,
enter an existing key, or exit. Google can return a portable API key or
temporary access for an existing account key. The query resumes after verification.
Replace a rejected argument or environment key at its reported source.
Use --no-login to disable automatic sign-in and recovery.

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
registerConfigCommand(program);
registerBillingCommands(program);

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
    process.stderr.write("Unexpected CLI error.\n");
    process.exitCode = ExitCode.GeneralError;
  }
}
