import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAuthCommand } from "../src/commands/auth.js";
import { registerBillingCommands } from "../src/commands/billing.js";
import { registerUsageCommand } from "../src/commands/usage.js";
import {
  credentials,
  CredentialStoreUnavailable,
  temporaryAccess,
} from "../src/utils/credentials.js";
import { openBrowser } from "../src/utils/browser.js";
import { mockResponse } from "./helpers.js";

vi.mock("../src/utils/credentials.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/credentials.js")>()),
  credentials: { read: vi.fn(), save: vi.fn(), remove: vi.fn() },
  authorizationStorage: { remove: vi.fn() },
  temporaryAccess: { read: vi.fn(), remove: vi.fn() },
}));

vi.mock("../src/utils/browser.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/browser.js")>()),
  openBrowser: vi.fn(),
  isInteractive: vi.fn((machineOutput?: boolean) => !machineOutput),
}));

const testKey = "nrs_live_sample_key_for_unit_tests";
const usage = {
  plan: "free",
  period: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" },
  units: { used: 4750, limit: 5000, remaining: 250 },
  rateLimit: { requestsPerMinute: 60 },
};

beforeEach(() => {
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  vi.stubEnv("NETRISKSCAN_BASE_URL", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(mockResponse(200, usage))),
  );
  vi.mocked(credentials.read).mockResolvedValue(null);
  vi.mocked(credentials.save).mockResolvedValue("os_credential_store");
  vi.mocked(temporaryAccess.read).mockResolvedValue(null);
  vi.mocked(temporaryAccess.remove).mockResolvedValue(false);
  vi.mocked(openBrowser).mockResolvedValue(true);
  process.exitCode = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

async function run(...args: string[]) {
  let output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const program = new Command();
  registerAuthCommand(program);
  registerBillingCommands(program);
  registerUsageCommand(program);
  await program.parseAsync(args, { from: "user" });
  return { output, code: process.exitCode ?? 0 };
}

describe("credential commands", () => {
  it("reports cached access as active when the selected key has only query scope", async () => {
    const accessToken = `nrs_cli_${"t".repeat(120)}`;
    vi.mocked(temporaryAccess.read).mockResolvedValue({
      accessToken,
      keyId: "1234abcd",
      expiresAt: Date.now() + 60_000,
    });
    vi.mocked(fetch).mockResolvedValue(mockResponse(403, { error: { code: "scope_not_allowed" } }));
    const result = await run("auth", "status", "--json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({
      status: "active",
      storage: "temporary",
      source: "os_temporary_access",
    });
    expect(result.output).not.toContain(accessToken);
  });

  it("validates a supplied key before saving it and does not print the key", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", testKey);
    const { output, code } = await run("auth", "save", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(output)).toEqual({ saved: true, storage: "os_credential_store" });
    expect(output).not.toContain(testKey);
    expect(credentials.save).toHaveBeenCalledWith(testKey);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.netriskscan.com/v1/usage",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${testKey}` }),
      }),
    );
  });

  it("reports a key store failure without claiming the key was saved", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", testKey);
    vi.mocked(credentials.save).mockRejectedValueOnce(new CredentialStoreUnavailable());
    const { output, code } = await run("auth", "save", "--json");
    expect(JSON.parse(output)).toMatchObject({ error: { code: "credential_store_unavailable" } });
    expect(code).toBe(3);
  });

  it("requires --reveal to show a stored key and masks status output", async () => {
    vi.mocked(credentials.read).mockResolvedValue({ key: testKey, storage: "os_credential_store" });
    expect((await run("auth", "show", "--reveal")).output).toContain(testKey);
    const status = await run("auth", "status", "--json");
    expect(JSON.parse(status.output)).toMatchObject({
      status: "active",
      storage: "saved",
      source: "os_credential_store",
      plan: "free",
      quota: { limit: 5000, used: 4750, remaining: 250 },
    });
    expect((await run("auth", "key")).output).not.toContain(testKey);
    expect(status.output).not.toContain(testKey);
    const machine = await run("auth", "show", "--json");
    expect(JSON.parse(machine.output)).toMatchObject({
      key: expect.stringContaining("****"),
    });
    expect(machine.output).not.toContain(testKey);
  });

  it("removes only the local key", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", testKey);
    vi.mocked(credentials.remove).mockResolvedValue(true);
    const { output } = await run("auth", "logout", "--json");
    expect(JSON.parse(output)).toEqual({
      removed: true,
      serverKeyRevoked: false,
      environmentKeyConfigured: true,
    });
    expect(credentials.remove).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("quota and billing commands", () => {
  it("returns the documented usage payload through the quota alias", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", testKey);
    const { output, code } = await run("quota", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(output)).toEqual(usage);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["upgrade", "https://www.netriskscan.com/pricing.html"],
    ["billing", "https://www.netriskscan.com/developer/billing"],
  ])("returns the official %s page as a JSON browser action", async (command, url) => {
    const { output, code } = await run(command, "--json");
    expect(JSON.parse(output)).toMatchObject({ error: { code: "browser_required", url } });
    expect(code).toBe(2);
    expect(openBrowser).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("opens the plans page without reporting a purchased plan", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", testKey);
    const { output } = await run("upgrade");
    expect(openBrowser).toHaveBeenCalledWith("plans");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(output).toContain("https://www.netriskscan.com/pricing.html");
    expect(output).not.toContain(testKey);
  });
});
