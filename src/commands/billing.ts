import type { Command } from "commander";
import { CliError } from "../output/errors.js";
import { isInteractive, openBrowser, WEB_PAGES } from "../utils/browser.js";
import { ExitCode } from "../utils/exitCode.js";
import {
  isOfficialApi,
  requestWithRecovery,
  requireSession,
  runCommand,
  type CommandOptions,
} from "./session.js";

export function registerBillingCommands(program: Command): void {
  for (const [name, page, description] of [
    ["upgrade", "plans", "Open NetRiskScan plans and upgrades in your browser"],
    ["billing", "billing", "Open NetRiskScan subscription and billing management"],
  ] as const) {
    program
      .command(name)
      .description(description)
      .option("--api-key <key>", "Developer API key (overrides the environment and OS store)")
      .option("--json", "Return a machine-readable browser action with its URL")
      .action((options: CommandOptions) =>
        runCommand(options, async () => {
          const url = WEB_PAGES[page];
          if (!isInteractive(options.json)) {
            throw new CliError(
              "browser_required",
              "Continue in a browser using the Developer Console.",
              ExitCode.InvalidArgument,
              url,
            );
          }
          if (!isOfficialApi(options)) {
            throw new CliError(
              "official_api_required",
              "This command requires the official NetRiskScan Developer API.",
              ExitCode.InvalidArgument,
              url,
            );
          }
          const session = await requireSession(options, false);
          const {
            value: { data },
          } = await requestWithRecovery(session, options, ({ client }) => client.getUsage());
          process.stderr.write(`Current plan: ${data.plan}\n`);
          if (!(await openBrowser(page))) {
            throw new CliError(
              "browser_open_failed",
              "Could not open the default browser. Open the URL directly.",
              ExitCode.GeneralError,
              url,
            );
          }
          process.stdout.write(
            `Opened ${url}\nSign in with the account that owns this key. Run npx netriskscan-cli usage to refresh the plan and quota after your changes.\n`,
          );
        }),
      );
  }
}
