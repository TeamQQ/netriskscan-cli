import type { Command } from "commander";
import { DEFAULT_BASE_URL } from "../client/NetRiskScanClient.js";
import { NetRiskScanApiError } from "../client/errors.js";
import { redactApiKey } from "../client/headers.js";
import { CliError, commandFailure } from "../output/errors.js";
import { printJson } from "../output/json.js";
import { formatNumber, formatUtcTimestamp, row } from "../output/format.js";
import type { UsageResponse } from "../client/types.js";
import { isInteractive, WEB_PAGES } from "../utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
  isTemporaryAccessToken,
  temporaryAccess,
} from "../utils/credentials.js";
import { ExitCode } from "../utils/exitCode.js";
import {
  createClient,
  isOfficialApi,
  loginInteractively,
  readLocalCredential,
  runCommand,
  suppliedKey,
  validateKey,
} from "./session.js";

interface AuthOptions {
  apiKey?: string;
  json?: boolean;
  stdin?: boolean;
}

export function registerAuthCommand(program: Command): void {
  const auth = program.command("auth").description("Manage local Developer API credentials");

  auth
    .command("login")
    .description("Sign in with Google and securely save temporary Developer API access")
    .option("--json", "Return a machine-readable error when browser interaction is required")
    .action((options: AuthOptions) => runCommand(options, () => loginInteractively(options)));

  auth
    .command("save")
    .description("Save an existing Developer API key in the OS credential store")
    .option("--stdin", "Read the key from piped stdin instead of NETRISKSCAN_API_KEY")
    .option("--json", "Output machine-readable JSON")
    .action((options: AuthOptions) =>
      runCommand(options, () => manageStore(() => saveKey(options))),
    );

  auth
    .command("show")
    .alias("key")
    .description("Display the full stored API key in an interactive terminal")
    .option("--json", "Return a machine-readable error without displaying the key")
    .action((options: AuthOptions) =>
      runCommand(options, () => manageStore(() => showKey(options))),
    );

  auth
    .command("status")
    .description("Show authentication, key source, current plan, and monthly quota")
    .option("--api-key <key>", "Check an explicit Developer API key")
    .option("--json", "Output machine-readable JSON with a masked key")
    .action((options: AuthOptions) => runCommand(options, () => showStatus(options)));

  auth
    .command("logout")
    .description("Remove the local key without revoking it at NetRiskScan")
    .option("--json", "Output machine-readable JSON")
    .action((options: AuthOptions) =>
      runCommand(options, () => manageStore(() => logout(options))),
    );
}

async function manageStore(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof CredentialStoreUnavailable) {
      throw new CliError("credential_store_unavailable", error.message, ExitCode.AuthError);
    }
    throw error;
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
    if (input.length > 4096) {
      throw new CliError(
        "invalid_api_key",
        "The supplied API key is too long.",
        ExitCode.AuthError,
      );
    }
  }
  return validateKey(input.trim());
}

async function saveKey(options: AuthOptions): Promise<void> {
  const key = options.stdin ? await readStdinKey() : suppliedKey()?.key;
  if (!key) {
    throw new CliError(
      "api_key_required",
      "Supply an existing API key through NETRISKSCAN_API_KEY or --stdin.",
      ExitCode.AuthError,
      WEB_PAGES.keys,
    );
  }
  if (isTemporaryAccessToken(key)) {
    throw new CliError("invalid_api_key", "Use auth login to save temporary access.", ExitCode.AuthError);
  }

  // The store is used only for the official API. A scope rejection confirms the key is recognized.
  const client = createClient(key, { baseUrl: DEFAULT_BASE_URL, maxRetries: "0" });
  try {
    await client.getUsage();
  } catch (error) {
    if (!(
      error instanceof NetRiskScanApiError &&
      error.status === 403 &&
      error.code === "scope_not_allowed"
    ))
      throw error;
  }
  await credentials.save(key);
  await temporaryAccess.remove();
  process.env.NETRISKSCAN_API_KEY = key;
  if (options.json) printJson({ saved: true, storage: "os_credential_store" });
  else
    process.stdout.write(
      "API key saved in the OS credential store. Rerun your original command.\n",
    );
}

async function showKey(options: AuthOptions): Promise<void> {
  if (!isInteractive(options.json)) {
    throw new CliError(
      "interactive_terminal_required",
      "Viewing a full API key requires an interactive terminal.",
      ExitCode.InvalidArgument,
    );
  }
  const key = await credentials.read();
  if (!key || isTemporaryAccessToken(key)) {
    throw new CliError(
      "api_key_required",
      "No stored API key to display. Use auth status to check temporary access.",
      ExitCode.AuthError,
      WEB_PAGES.keys,
    );
  }
  validateKey(key);
  let plan = "Unavailable";
  try {
    const { data } = await createClient(key, {
      baseUrl: DEFAULT_BASE_URL,
      maxRetries: "0",
    }).getUsage();
    plan = data.plan;
  } catch {
    // The locally stored key is available to its owner even if the API is unreachable.
  }
  process.stdout.write(
    `${row("Plan", plan)}\n\nYour stored API key is a sensitive credential. Keep it private.\n${key}\n`,
  );
}

async function showStatus(options: AuthOptions): Promise<void> {
  const supplied = suppliedKey(options.apiKey);
  let stored: Awaited<ReturnType<typeof readLocalCredential>> = null;
  let storage = "empty";
  try {
    stored = await readLocalCredential();
    if (stored) storage = stored.keyId ? "temporary" : "saved";
  } catch (error) {
    if (!(error instanceof CredentialStoreUnavailable)) throw error;
    storage = "unavailable";
  }
  const selected = supplied ?? (isOfficialApi(options) ? stored : null);
  const key = selected?.key;
  let status = "not_configured";
  let usage: UsageResponse | undefined;
  let failure: ReturnType<typeof commandFailure> | undefined;
  if (key) {
    try {
      const { data } = await createClient(key, { ...options, maxRetries: "0" }).getUsage();
      status = "active";
      usage = data;
    } catch (error) {
      if (error instanceof NetRiskScanApiError && error.code === "scope_not_allowed" && isTemporaryAccessToken(key)) {
        status = "active";
      } else {
        failure = commandFailure(error);
        status = failure.info.code;
        process.exitCode = failure.exitCode;
      }
    }
  }
  const details = {
    configured: Boolean(key),
    status,
    source: supplied?.source ?? (key ? (stored?.keyId ? "os_temporary_access" : "os_credential_store") : undefined),
    key: key && !isTemporaryAccessToken(key) ? redactApiKey(key) : undefined,
    plan: usage?.plan,
    accountStatus: status === "active" ? "active" : undefined,
    quota: usage?.units,
    quotaResetAt: usage?.period.end,
    storage,
    error: failure?.info,
  };
  if (options.json) {
    printJson(details);
  } else {
    const lines = [
      row("Authentication", status),
      row("Local credential", storage),
      row("Key source", details.source ?? "Unavailable"),
      row("Key", details.key ?? "Unavailable"),
      row("Plan", usage?.plan ?? "Unavailable"),
      row("Account status", usage ? "Active" : "Unavailable"),
      row("Google account", "See Developer Console"),
    ];
    if (usage) {
      lines.push(
        row("Monthly limit", formatNumber(usage.units.limit)),
        row("Used", formatNumber(usage.units.used)),
        row("Remaining", formatNumber(usage.units.remaining)),
        row("Resets", formatUtcTimestamp(usage.period.end) ?? usage.period.end),
      );
    }
    if (failure) lines.push(failure.info.message);
    if (!key) lines.push(WEB_PAGES.keys);
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}

async function logout(options: AuthOptions): Promise<void> {
  await authorizationStorage.remove();
  const removedKey = await credentials.remove();
  const removedTemporary = await temporaryAccess.remove();
  const removed = removedKey || removedTemporary;
  const environmentKeyConfigured = Boolean(process.env.NETRISKSCAN_API_KEY);
  if (options.json) {
    printJson({ removed, serverKeyRevoked: false, environmentKeyConfigured });
  } else {
    const local = removed ? "Removed the local credential." : "No local credential was saved.";
    process.stdout.write(
      `${local} The server API key remains valid until revoked in the Developer Console.\n`,
    );
    if (environmentKeyConfigured)
      process.stdout.write(
        "NETRISKSCAN_API_KEY is still set in this shell. Clear it in the parent shell to stop using it.\n",
      );
  }
}
