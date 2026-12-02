import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Command } from "commander";
import { DEFAULT_BASE_URL } from "../client/NetRiskScanClient.js";
import {
  isAccountRestrictedError,
  isRecoverableAuthError,
  NetRiskScanApiError,
} from "../client/errors.js";
import { redactApiKey } from "../client/headers.js";
import type { UsageResponse } from "../client/types.js";
import { CliError, commandFailure } from "../output/errors.js";
import { formatNumber, formatUtcTimestamp, row } from "../output/format.js";
import { printJson } from "../output/json.js";
import { WEB_PAGES } from "../utils/browser.js";
import {
  authorizationStorage,
  credentials,
  isKeySyntax,
  isTemporaryAccessToken,
  temporaryAccess,
} from "../utils/credentials.js";
import { ExitCode } from "../utils/exitCode.js";
import { authorizeGoogle } from "./googleAuthorization.js";
import {
  createClient,
  mayAuthorize,
  missingKey,
  resolveApiKey,
  runCommand,
  validateKey,
  type CommandOptions,
  type ResolvedKey,
} from "./session.js";

interface AuthOptions extends CommandOptions {
  stdin?: boolean;
  reveal?: boolean;
  temporary?: boolean;
}

export function registerAuthCommand(program: Command): void {
  const auth = program.command("auth").description("Manage local Developer API credentials");

  auth
    .command("login")
    .description("Verify a configured key or sign in with Google")
    .option("--api-key <key>", "Use an existing Developer API key for this command")
    .option("--no-login", "Disable browser sign-in")
    .option("--temporary", "Request temporary query access for a Google account with an active key")
    .option("--json", "Output machine-readable status or errors")
    .action((options: AuthOptions) =>
      runCommand(options, async () => {
        const selected = await resolveApiKey(options);
        if (selected) return showStatus(options, selected);
        if (!mayAuthorize(options)) throw missingKey(options);
        await authorizeGoogle({
          machineOutput: Boolean(options.json),
          operation: options.temporary ? "check" : undefined,
          requireStoredAccess: true,
        });
        if (options.json) printJson({ configured: true, source: "google_oauth" });
      }),
    );

  auth
    .command("save")
    .description("Verify and save an existing Developer API key")
    .option("--stdin", "Read the key from piped stdin instead of NETRISKSCAN_API_KEY")
    .option("--json", "Output machine-readable JSON")
    .action((options: AuthOptions) => runCommand(options, () => saveLegacyKey(options)));

  auth
    .command("show")
    .alias("key")
    .description("Display the masked local API key")
    .option("--reveal", "Display the full local API key")
    .option("--json", "Output machine-readable JSON")
    .action((options: AuthOptions) => runCommand(options, () => showKey(options)));

  auth
    .command("status")
    .description("Verify the selected key and show its source, plan, and quota")
    .option("--api-key <key>", "Check an explicit Developer API key")
    .option("--no-login", "Keep status non-interactive")
    .option("--json", "Output machine-readable JSON with a masked key")
    .action((options: AuthOptions) =>
      runCommand(options, async () => showStatus(options, await resolveApiKey(options))),
    );

  auth
    .command("logout")
    .description("Remove credentials and pending authorization from this machine")
    .option("--json", "Output machine-readable JSON")
    .action((options: AuthOptions) => runCommand(options, () => deleteKey(options)));
}

export function registerConfigCommand(program: Command): void {
  const config = program.command("config").description("Manage the API key on this machine");

  config
    .command("set <setting> [value]")
    .description("Save api-key from a value, hidden terminal input, or stdin")
    .option("--stdin", "Read the API key from piped stdin")
    .option("--json", "Output machine-readable JSON")
    .action((setting: string, value: string | undefined, options: AuthOptions) =>
      runCommand(options, async () => {
        requireKeySetting(setting);
        if (value !== undefined && options.stdin) {
          throw new CliError(
            "conflicting_key_input",
            "Supply a value or --stdin.",
            ExitCode.InvalidArgument,
          );
        }
        const key = value ?? (options.stdin ? await readStdinKey() : await promptForKey());
        await saveKey(key, options);
      }),
    );

  config
    .command("get <setting>")
    .description("Read the local api-key in masked form")
    .option("--reveal", "Display the full local API key")
    .option("--json", "Output machine-readable JSON")
    .action((setting: string, options: AuthOptions) =>
      runCommand(options, async () => {
        requireKeySetting(setting);
        await showKey(options);
      }),
    );

  config
    .command("delete <setting>")
    .description("Remove the local api-key")
    .option("--json", "Output machine-readable JSON")
    .action((setting: string, options: AuthOptions) =>
      runCommand(options, async () => {
        requireKeySetting(setting);
        await deleteKey(options);
      }),
    );
}

function requireKeySetting(setting: string): void {
  if (setting !== "api-key") {
    throw new CliError(
      "unknown_setting",
      "The supported setting is api-key.",
      ExitCode.InvalidArgument,
    );
  }
}

async function readStdinKey(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new CliError(
      "piped_key_required",
      "Pipe the key from a secret manager into stdin.",
      ExitCode.InvalidArgument,
    );
  }
  let input = "";
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (input.length > 4098) {
      throw new CliError(
        "invalid_api_key",
        "The supplied API key is too long.",
        ExitCode.AuthError,
      );
    }
  }
  return input.trim();
}

async function promptForKey(): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new CliError(
      "key_input_required",
      "Use an interactive terminal or pipe the API key into config set api-key --stdin.",
      ExitCode.InvalidArgument,
    );
  }
  const muted = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  });
  process.stderr.write("API key: ");
  try {
    return await new Promise<string>((resolve, reject) => {
      const cancel = () =>
        reject(new CliError("key_input_canceled", "API key input canceled.", ExitCode.AuthError));
      input.once("line", resolve);
      input.once("SIGINT", cancel);
      input.once("close", cancel);
      input.once("error", cancel);
    });
  } finally {
    input.close();
    process.stderr.write("\n");
  }
}

function permanentKey(value: string): string {
  const key = validateKey(value);
  if (isTemporaryAccessToken(key)) {
    throw new CliError(
      "invalid_api_key",
      "Configure a permanent API key from the Developer Console.",
      ExitCode.AuthError,
    );
  }
  return key;
}

async function saveLegacyKey(options: AuthOptions): Promise<void> {
  const value = options.stdin ? await readStdinKey() : process.env.NETRISKSCAN_API_KEY;
  if (value === undefined) throw missingKey(options);

  const key = permanentKey(value);
  const client = createClient(key, { baseUrl: DEFAULT_BASE_URL, maxRetries: "0" });
  try {
    await client.getUsage();
  } catch (error) {
    if (!isScopeRefusal(error)) throw error;
  }
  await saveKey(key, options);
}

async function saveKey(value: string, options: AuthOptions): Promise<void> {
  const storage = await credentials.save(permanentKey(value));
  if (options.json) printJson({ saved: true, storage });
  else process.stdout.write(`API key saved locally (${storage}). Run auth status to verify it.\n`);
}

async function showKey(options: AuthOptions): Promise<void> {
  const saved = await credentials.read();
  if (!saved || isTemporaryAccessToken(saved.key)) {
    throw new CliError(
      "api_key_required",
      "No local API key is configured.",
      ExitCode.AuthError,
      WEB_PAGES.keys,
    );
  }
  const key = options.reveal ? saved.key : redactApiKey(saved.key);
  if (options.json) printJson({ key, storage: saved.storage });
  else process.stdout.write(`${key}\n`);
}

function isScopeRefusal(error: unknown): boolean {
  return (
    error instanceof NetRiskScanApiError &&
    error.status === 403 &&
    error.code === "scope_not_allowed"
  );
}

async function showStatus(options: AuthOptions, selected: ResolvedKey | null): Promise<void> {
  let status = "not_configured";
  let usage: UsageResponse | undefined;
  let verified = false;
  let accountStatus: string | undefined;
  let failure: ReturnType<typeof commandFailure> | undefined;
  if (selected) {
    try {
      const { data } = await createClient(selected.key, { ...options, maxRetries: "0" }).getUsage();
      usage = data;
      verified = true;
      accountStatus = "active";
      status = "active";
    } catch (error) {
      failure = commandFailure(error);
      if (isScopeRefusal(error)) {
        // The API authenticates the key before checking usage:read.
        verified = true;
        status = "active";
        accountStatus = "active";
      } else {
        process.exitCode = failure.exitCode;
        status =
          error instanceof CliError && error.code === "invalid_api_key" ? "invalid" : "unverified";
        if (error instanceof NetRiskScanApiError) {
          if (error.apiKeyExpired || isRecoverableAuthError(error.status, error.code)) {
            status = "invalid";
          } else if (isAccountRestrictedError(error.code)) {
            status = "restricted";
            // api_key_disabled can represent several key, account or plan states.
            accountStatus = error.code === "api_key_disabled" ? undefined : error.code;
          }
        }
      }
    }
  }
  const details = {
    configured: Boolean(selected),
    verified,
    status,
    source: selected?.source,
    key:
      selected && isKeySyntax(selected.key) && !isTemporaryAccessToken(selected.key)
        ? redactApiKey(selected.key)
        : undefined,
    plan: usage?.plan,
    accountStatus,
    quota: usage?.units,
    quotaResetAt: usage?.period.end,
    storage: selected?.keyId
      ? "temporary"
      : selected?.source === "credential_file" || selected?.source === "os_credential_store"
        ? "saved"
        : undefined,
    error: failure?.info,
  };
  if (options.json) {
    printJson(details);
    return;
  }

  const lines = [
    row("Authentication", status),
    row("Server verified", verified ? "Yes" : "No"),
    row("Key source", details.source ?? "Unavailable"),
    row("Key", details.key ?? "Unavailable"),
    row("Plan", usage?.plan ?? "Unavailable"),
    row("Account status", accountStatus ?? "Unavailable"),
  ];
  if (usage) {
    lines.push(
      row("Monthly limit", formatNumber(usage.units.limit)),
      row("Used", formatNumber(usage.units.used)),
      row("Remaining", formatNumber(usage.units.remaining)),
      row("Resets", formatUtcTimestamp(usage.period.end) ?? usage.period.end),
    );
  }
  if (failure) {
    lines.push(failure.info.message);
    if (failure.info.action) lines.push(failure.info.action);
    if (failure.info.upgradeUrl) lines.push(failure.info.upgradeUrl);
  }
  if (!selected) lines.push(WEB_PAGES.keys);
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function deleteKey(options: AuthOptions): Promise<void> {
  await authorizationStorage.remove();
  const removedTemporary = await temporaryAccess.remove();
  const removedKey = await credentials.remove();
  const removed = removedKey || removedTemporary;
  const environmentKeyConfigured = process.env.NETRISKSCAN_API_KEY !== undefined;
  if (options.json) {
    printJson({ removed, serverKeyRevoked: false, environmentKeyConfigured });
  } else {
    process.stdout.write(
      removed ? "Removed the local credential.\n" : "No local credential was saved.\n",
    );
    process.stdout.write("The server API key remains usable on other machines.\n");
    if (environmentKeyConfigured)
      process.stdout.write("NETRISKSCAN_API_KEY is still set in this shell.\n");
  }
}
