import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerCheckCommand } from "../src/commands/check.js";
import { registerAuthCommand, registerConfigCommand } from "../src/commands/auth.js";
import { registerUsageCommand } from "../src/commands/usage.js";
import { credentials, temporaryAccess } from "../src/utils/credentials.js";
import { authorizeGoogle } from "../src/commands/googleAuthorization.js";
import { mockResponse } from "./helpers.js";

vi.mock("../src/commands/googleAuthorization.js", async (original) => ({
  ...(await original<typeof import("../src/commands/googleAuthorization.js")>()),
  authorizeGoogle: vi.fn(),
}));
vi.mock("../src/utils/browser.js", async (original) => ({
  ...(await original<typeof import("../src/utils/browser.js")>()),
  canAuthorizeInBrowser: () => true,
}));
vi.mock("../src/utils/credentials.js", async (original) => ({
  ...(await original<typeof import("../src/utils/credentials.js")>()),
  credentials: { read: vi.fn(), save: vi.fn(), remove: vi.fn() },
  temporaryAccess: { read: vi.fn(), remove: vi.fn() },
  authorizationStorage: { remove: vi.fn() },
}));

const local = "fixture_local_key_only";
const env = "fixture_env_key_only";
const cli = "fixture_argument_key_only";
const data = {
  risk: { index: 90 },
  flags: {},
  plan: "free",
  units: { used: 1, limit: 2, remaining: 1 },
  period: { start: "2026-12-01", end: "2027-01-01" },
};

beforeEach(() => {
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  vi.stubEnv("NETRISKSCAN_BASE_URL", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(mockResponse(200, data))),
  );
  vi.mocked(credentials.read).mockResolvedValue({ key: local, storage: "os_credential_store" });
  vi.mocked(credentials.save).mockResolvedValue("os_credential_store");
  vi.mocked(credentials.remove).mockResolvedValue(true);
  vi.mocked(temporaryAccess.read).mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

async function run(...args: string[]) {
  process.exitCode = undefined;
  let stdout = "";
  let stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((data) => {
    stdout += String(data);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((data) => {
    stderr += String(data);
    return true;
  });
  const program = new Command();
  registerCheckCommand(program);
  registerAuthCommand(program);
  registerConfigCommand(program);
  registerUsageCommand(program);
  program.exitOverride();
  await program.parseAsync(args, { from: "user" });
  return { stdout, stderr, exit: process.exitCode ?? 0 };
}

it("uses argument, environment and local key in strict order across commands without persisting overrides", async () => {
  vi.stubEnv("NETRISKSCAN_API_KEY", env);
  expect((await run("check", "8.8.8.8", "--api-key", cli, "--no-login", "--json")).exit).toBe(0);
  expect((await run("auth", "status", "--json")).exit).toBe(0);
  expect(credentials.read).not.toHaveBeenCalled();
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  expect((await run("quota", "--json")).exit).toBe(0);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.map(([, request]) =>
        new Headers((request as RequestInit).headers).get("authorization"),
      ),
  ).toEqual(["Bearer " + cli, "Bearer " + env, "Bearer " + local]);
  expect(credentials.save).not.toHaveBeenCalled();
  expect(authorizeGoogle).not.toHaveBeenCalled();
});

it("refuses a rejected environment key without reading or changing the local key", async () => {
  vi.stubEnv("NETRISKSCAN_API_KEY", env);
  vi.mocked(fetch).mockResolvedValue(
    mockResponse(401, {
      error: { code: "invalid_api_key", message: "Bearer " + env, requestId: env },
    }),
  );
  const result = await run("check", "8.8.8.8", "--json", "--debug");
  expect(result.exit).toBe(3);
  expect(JSON.parse(result.stdout)).toMatchObject({
    error: {
      code: "invalid_api_key",
      source: "environment",
      action: "Update the NETRISKSCAN_API_KEY environment variable and retry.",
    },
  });
  expect(result.stdout + result.stderr).not.toContain(env);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(credentials.read).not.toHaveBeenCalled();
  expect(credentials.remove).not.toHaveBeenCalled();
  expect(authorizeGoogle).not.toHaveBeenCalled();
});

it("fails without contacting the network when --no-login finds no key", async () => {
  vi.mocked(credentials.read).mockResolvedValue(null);
  const result = await run("check", "8.8.8.8", "--no-login", "--json");
  expect(result.exit).toBe(3);
  expect(JSON.parse(result.stdout)).toMatchObject({
    error: {
      code: "api_key_required",
      url: "https://www.netriskscan.com/developer/register",
      freeMonthlyQuota: 500,
    },
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(authorizeGoogle).not.toHaveBeenCalled();
});

it("shows the Free allowance only for the official API in interactive errors", async () => {
  vi.mocked(credentials.read).mockResolvedValue(null);
  const official = await run("check", "8.8.8.8", "--no-login");
  expect(official.stderr).toContain("Free developer allowance: 500 requests/month.");
  vi.stubEnv("NETRISKSCAN_BASE_URL", "https://example.invalid");
  const custom = await run("check", "8.8.8.8", "--no-login");
  expect(custom.stderr).not.toContain("Free developer allowance");
  expect(fetch).not.toHaveBeenCalled();
});

it("stores explicitly configured keys offline and requires --reveal for plaintext output", async () => {
  const saved = await run("config", "set", "api-key", local, "--json");
  expect(saved.exit).toBe(0);
  expect(saved.stdout).not.toContain(local);
  expect(credentials.save).toHaveBeenCalledWith(local);
  expect((await run("config", "get", "api-key", "--json")).stdout).not.toContain(local);
  expect(JSON.parse((await run("config", "get", "api-key", "--reveal", "--json")).stdout).key).toBe(
    local,
  );
  expect(JSON.parse((await run("config", "get", "api-key", "--show", "--json")).stdout).key).toBe(
    local,
  );
  expect((await run("auth", "key")).stdout).not.toContain(local);
  expect((await run("config", "unset", "api-key", "--json")).exit).toBe(0);
  expect(credentials.remove).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it("uses a configured key for explicit login without opening Google", async () => {
  vi.stubEnv("NETRISKSCAN_API_KEY", env);
  const result = await run("auth", "login", "--json");
  expect(JSON.parse(result.stdout)).toMatchObject({
    configured: true,
    verified: true,
    source: "environment",
  });
  expect(authorizeGoogle).not.toHaveBeenCalled();
  expect(credentials.read).not.toHaveBeenCalled();
});

it("distinguishes a network failure from an invalid key in auth status", async () => {
  vi.stubEnv("NETRISKSCAN_API_KEY", env);
  vi.mocked(fetch).mockRejectedValue(new TypeError("Network down"));
  const result = await run("auth", "status", "--json");
  expect(result.exit).toBe(4);
  expect(JSON.parse(result.stdout)).toMatchObject({
    configured: true,
    verified: false,
    status: "unverified",
    source: "environment",
    error: { code: "network_error" },
  });
});
