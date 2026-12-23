import { constants, createHash, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeGoogle } from "../src/commands/googleAuthorization.js";
import { registerAuthCommand } from "../src/commands/auth.js";
import { registerCheckCommand } from "../src/commands/check.js";
import { registerBatchCommand } from "../src/commands/batch.js";
import { registerUsageCommand } from "../src/commands/usage.js";
import { chooseRecovery, promptForKey } from "../src/commands/credentialInput.js";
import { LOOPBACK_AUTHORIZATION_PAGE, openAuthorizationBrowser } from "../src/utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
  temporaryAccess,
  type TemporaryAccess,
} from "../src/utils/credentials.js";
import { mockResponse } from "./helpers.js";

vi.mock("../src/utils/browser.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/browser.js")>()),
  isInteractive: vi.fn((json?: boolean) => !json),
  canAuthorizeInBrowser: vi.fn(() => true),
  openAuthorizationBrowser: vi.fn(),
}));
vi.mock("../src/utils/installation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/installation.js")>()),
  getInstallationId: vi.fn(async () => "1".repeat(32)),
}));
vi.mock("../src/commands/credentialInput.js", () => ({
  chooseRecovery: vi.fn(async () => "google"),
  promptForKey: vi.fn(),
}));
vi.mock("../src/utils/credentials.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/credentials.js")>()),
  credentials: { read: vi.fn(), save: vi.fn(), remove: vi.fn() },
  authorizationStorage: { read: vi.fn(), save: vi.fn(), remove: vi.fn() },
  temporaryAccess: { read: vi.fn(), save: vi.fn() },
}));
const browserFetch = globalThis.fetch;
const keyId = "1234abcd";
const key = `nrs_live_${keyId}_this_is_not_a_real_credential`;
const risk = {
  requestId: "req_test_cli",
  risk: { index: 92, band: "excellent", assessmentGrade: "complete" },
  flags: {},
  network: {},
};
const path = "/v1/cli/authorization/loopback";
let pending: number[] | null;
let savedKey: string | null;
let storedAccess: TemporaryAccess | null;

beforeEach(() => {
  pending = null;
  savedKey = null;
  storedAccess = null;
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  vi.stubEnv("NETRISKSCAN_BASE_URL", undefined);
  vi.mocked(openAuthorizationBrowser).mockResolvedValue(true);
  vi.mocked(credentials.read).mockImplementation(async () =>
    savedKey ? { key: savedKey, storage: "os_credential_store" } : null,
  );
  vi.mocked(credentials.save).mockImplementation(async (value) => {
    savedKey = value;
    return "os_credential_store";
  });
  vi.mocked(credentials.remove).mockImplementation(async () => {
    const had = savedKey !== null;
    savedKey = null;
    return had;
  });
  vi.mocked(authorizationStorage.read).mockImplementation(async () => pending);
  vi.mocked(authorizationStorage.save).mockImplementation(async (value) => {
    pending = Array.from(value);
    return "os_credential_store";
  });
  vi.mocked(authorizationStorage.remove).mockImplementation(async () => {
    pending = null;
    return true;
  });
  vi.mocked(temporaryAccess.read).mockImplementation(async () => storedAccess);
  vi.mocked(temporaryAccess.save).mockImplementation(async (access) => {
    storedAccess = access;
    return "os_credential_store";
  });
  process.exitCode = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

interface FixtureOptions {
  badState?: boolean;
  badProof?: boolean;
  badCode?: boolean;
  canceled?: boolean;
  unavailable?: boolean;
  legacyBrowser?: boolean;
  expire?: boolean;
  loseFirstExchangeResponse?: boolean;
  existing?: boolean;
  encryptedExisting?: boolean;
  temporaryAccess?: boolean;
  exchangeError?:
    "scope_not_allowed" | "no_active_api_key" | "account_not_active" | "key_limit_reached";
  longEmail?: boolean;
  usageAvailable?: boolean;
  storeUnavailable?: boolean;
  firstRiskError?: string;
  riskStatus?: number;
  riskKeyExpired?: boolean;
  repeatRiskError?: boolean;
  rejectReplacement?: boolean;
  rejectRiskAt?: number;
}

const accessToken = `nrs_cli_${"t".repeat(120)}`;
const usage = {
  plan: "free",
  period: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" },
  units: { used: 180, limit: 500, remaining: 320 },
  rateLimit: { requestsPerMinute: 30 },
};

function api(options: FixtureOptions = {}) {
  const calls: string[] = [];
  const riskHeaders: (string | null)[] = [];
  const exchangeBodies: string[] = [];
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  let start: Record<string, string> = {};
  let codeUsed = false;
  let browserResult: Promise<Response> | undefined;
  let issued = 0;
  const fetch = vi.fn(async (input: string, init: RequestInit) => {
    const route = new URL(input).pathname;
    calls.push(route);
    if (route === "/v1/usage") {
      if (options.usageAvailable) return mockResponse(200, usage);
      return options.rejectReplacement
        ? mockResponse(401, { error: { code: "invalid_api_key", requestId: "req_replacement" } })
        : mockResponse(403, { error: { code: "scope_not_allowed" } });
    }
    if (route.startsWith("/v1/ip-risk/")) {
      riskHeaders.push(new Headers(init.headers).get("authorization"));
      if (
        options.firstRiskError &&
        (riskHeaders.length === (options.rejectRiskAt ?? 1) || options.repeatRiskError)
      ) {
        return mockResponse(
          options.riskStatus ?? 401,
          {
            error: { code: options.firstRiskError, message: "Access refused." },
          },
          options.riskKeyExpired
            ? { "X-NetRiskScan-Key-Expired": "true" }
            : options.firstRiskError === "quota_exhausted"
              ? {
                  "X-Developer-Plan": "free",
                  "X-Quota-Limit": "500",
                  "X-Quota-Used": "500",
                  "X-Quota-Remaining": "0",
                  "X-Quota-Reset": "1893456000",
                  "X-Upgrade-Url": "https://www.netriskscan.com/pricing.html?source=cli",
                }
              : undefined,
        );
      }
      return mockResponse(200, risk);
    }
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.redirect).toBe("error");
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    if (route === path) {
      if (options.unavailable) return mockResponse(404, { error: { code: "not_found" } });
      start = body;
      expect(body.transactionId).toMatch(/^[a-f0-9]{32}$/);
      expect(body.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(body.installationId).toBe("1".repeat(32));
      expect(body.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
      if (options.legacyBrowser) {
        return mockResponse(200, {
          transactionId: body.transactionId,
          browserUrl: "https://www.netriskscan.com/developer/cli",
          confirmationCode: "00000000",
          expiresAt,
        });
      }
      return mockResponse(200, {
        flow: "loopback",
        transactionId: body.transactionId,
        browserUrl: `${LOOPBACK_AUTHORIZATION_PAGE}#transactionId=${body.transactionId}&state=${body.state}`,
        expiresAt: options.expire ? "2000-01-01T00:00:00Z" : expiresAt,
      });
    }
    expect(route).toContain(`${path}/${start.transactionId}/`);
    expect(createHash("sha256").update(body.codeVerifier).digest("base64url")).toBe(
      start.codeChallenge,
    );
    expect(body.codeVerifier).not.toBe(start.state);
    expect(body.authorizationCode).toBe(code);
    if (route.endsWith("/exchange")) {
      exchangeBodies.push(String(init.body));
      if (!options.storeUnavailable)
        expect(Buffer.from(pending ?? []).toString("utf8")).toContain(code);
      if (options.badCode || options.badProof) {
        return mockResponse(401, { error: { code: "invalid_transaction_proof", message: code } });
      }
      if (codeUsed) return mockResponse(409, { error: { code: "authorization_code_used" } });
      codeUsed = true;
      if (options.exchangeError)
        return mockResponse(403, { error: { code: options.exchangeError } });
      if (options.temporaryAccess)
        return mockResponse(200, {
          status: "access_token",
          accountEmail: "fixture@example.com",
          keyId,
          encryptedApiKey: null,
          encryption: null,
          expiresAt,
          accessToken,
          accessTokenExpiresAt: expiresAt,
        });
      if (options.existing)
        return mockResponse(200, {
          status: "existing",
          accountEmail: "fixture@example.com",
          keyId,
          encryptedApiKey: null,
          encryption: null,
          expiresAt,
        });
      const ciphertext = publicEncrypt(
        {
          key: createPublicKey({
            key: Buffer.from(start.publicKey, "base64"),
            format: "der",
            type: "spki",
          }),
          padding: constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(key),
      ).toString("base64");
      if (!options.encryptedExisting) issued++;
      if (options.loseFirstExchangeResponse)
        throw new Error("Simulated network disconnect after issuance");
      return mockResponse(200, {
        status: options.encryptedExisting ? "existing" : "issued",
        accountEmail: options.longEmail ? `${"a".repeat(240)}@example.com` : "fixture@example.com",
        keyId,
        encryptedApiKey: ciphertext,
        encryption: "RSA-OAEP-256",
        expiresAt,
      });
    }
    expect(route.endsWith("/acknowledge")).toBe(true);
    if (!options.temporaryAccess) expect(savedKey).toBe(key);
    return new Response(null, { status: 204 });
  });
  const launcher = vi.mocked(openAuthorizationBrowser);
  const open = launcher.getMockImplementation();
  launcher.mockImplementation(async (url) => {
    expect(url).toBe(
      `${LOOPBACK_AUTHORIZATION_PAGE}#transactionId=${start.transactionId}&state=${start.state}`,
    );
    const callback = new URL(start.redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", "a".repeat(43));
    if (options.badState) expect((await browserFetch(callback)).status).toBe(400);
    callback.searchParams.set("state", start.state);
    if (options.canceled) {
      callback.searchParams.delete("code");
      callback.searchParams.set("error", "access_denied");
    }
    browserResult = browserFetch(callback);
    return (await open?.(url)) ?? true;
  });
  vi.stubGlobal("fetch", fetch);
  return {
    calls,
    code,
    get operation() {
      return start.operation;
    },
    riskHeaders,
    exchangeBodies,
    get browserResult() {
      return browserResult;
    },
    get redirectUri() {
      return start.redirectUri;
    },
    get issued() {
      return issued;
    },
  };
}

async function runCommand(...args: string[]) {
  let stdout = "";
  let stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  process.exitCode = undefined;
  const program = new Command();
  registerCheckCommand(program);
  registerBatchCommand(program);
  registerAuthCommand(program);
  registerUsageCommand(program);
  await program.parseAsync(args, { from: "user" });
  return { stdout, stderr, exit: process.exitCode ?? 0 };
}

const run = (...extra: string[]) => runCommand("check", "8.8.8.8", ...extra);

describe("Google authorization and the original risk command", () => {
  it("offers the same authentication menu for a first-time query and resumes with an entered key", async () => {
    vi.mocked(chooseRecovery).mockResolvedValueOnce("key");
    vi.mocked(promptForKey).mockResolvedValueOnce(key);
    const service = api();
    const result = await run();
    expect(result.exit).toBe(0);
    expect(vi.mocked(chooseRecovery).mock.calls).toEqual([[]]);
    expect(service.calls).toEqual(["/v1/usage", "/v1/ip-risk/8.8.8.8"]);
    expect(service.riskHeaders).toEqual([`Bearer ${key}`]);
    expect(vi.mocked(credentials.save).mock.calls).toEqual([[key]]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(result.stdout + result.stderr).not.toContain(key);
  });

  it("exits from the first-time menu without API calls, browser launch, or writes", async () => {
    vi.mocked(chooseRecovery).mockResolvedValueOnce("exit");
    const service = api();
    const result = await run();
    expect(result.exit).toBe(3);
    expect(chooseRecovery).toHaveBeenCalledOnce();
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(service.calls).toEqual([]);
    expect(credentials.save).not.toHaveBeenCalled();
  });

  it("reuses temporary access from explicit login when there is no saved permanent key", async () => {
    const service = api({ temporaryAccess: true });
    const login = await runCommand("auth", "login", "--temporary");
    expect(login.exit).toBe(0);
    expect(service.operation).toBe("check");
    expect(login.stderr).not.toContain(accessToken);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(temporaryAccess.save).toHaveBeenCalledOnce();
    expect(service.riskHeaders).toHaveLength(0);

    const query = await run("--json");
    expect(query.exit).toBe(0);
    expect(JSON.parse(query.stdout)).toEqual(risk);
    expect(service.riskHeaders).toEqual([`Bearer ${accessToken}`]);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
  });

  it.each(["scope_not_allowed", "no_active_api_key"] as const)(
    "reports %s without retrying the query or creating a key",
    async (exchangeError) => {
      const service = api({ exchangeError });
      const result = await run("--json");
      expect(result.exit).toBe(3);
      expect(JSON.parse(result.stdout).error.code).toBe(exchangeError);
      expect(service.riskHeaders).toHaveLength(0);
      expect(credentials.save).not.toHaveBeenCalled();
      expect(pending).toBeNull();
    },
  );

  it("waits for the loopback callback, saves the key before querying, then reuses it", async () => {
    const service = api({ badState: true });
    const first = await run("--fail-below", "90");
    expect(first.exit).toBe(0);
    expect(vi.mocked(chooseRecovery).mock.calls).toEqual([[]]);
    expect(first.stdout).not.toContain(key);
    const browserResponse = await service.browserResult;
    expect(browserResponse?.status).toBe(200);
    expect(await browserResponse?.text()).toBe(
      "NetRiskScan CLI Authorization Successful\n\n" +
        "Your account has been authenticated and the CLI has an API key.\n\n" +
        "You can close this window and return to your terminal.\n",
    );
    expect(first.stderr).toContain("Account: fixture@example.com");
    expect(first.stderr).toContain("Resuming previous request");
    expect(first.stderr).not.toMatch(/confirmation code|Authorize installation/i);
    expect(first.stderr).not.toContain(key);
    expect(first.stderr).toContain("config get api-key --show");
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAuthorizationBrowser).mock.calls[0]?.[0]).toMatch(
      /^https:\/\/www\.netriskscan\.com\/developer\/cli\/loopback#/,
    );
    expect(service.calls[0]).toBe(path);
    expect(service.operation).toBe("check");
    expect(service.calls.at(-2)).toMatch(/\/acknowledge$/);
    expect(service.calls.at(-1)).toBe("/v1/ip-risk/8.8.8.8");
    expect(service.exchangeBodies).toHaveLength(1);
    expect(service.issued).toBe(1);
    expect(service.riskHeaders).toEqual([`Bearer ${key}`]);
    expect(pending).toBeNull();
    await expect(browserFetch(service.redirectUri)).rejects.toThrow();
    delete process.env.NETRISKSCAN_API_KEY;
    const second = await run("--json");
    expect(JSON.parse(second.stdout)).toEqual(risk);
    expect(second.stdout).not.toContain(key);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(service.exchangeBodies).toHaveLength(1);
  });

  it("prints a same-device fallback URL and preserves JSON output after sign-in", async () => {
    vi.mocked(openAuthorizationBrowser).mockResolvedValue(false);
    api();
    const result = await run("--json");
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain(LOOPBACK_AUTHORIZATION_PAGE + "#");
    expect(JSON.parse(result.stdout)).toEqual(risk);
    expect(result.stdout).not.toContain(key);
    expect(result.stderr).not.toContain(key);
  });

  it("recovers the locally saved ciphertext if writing the credential failed after exchange", async () => {
    const service = api();
    vi.mocked(credentials.save).mockRejectedValueOnce(new CredentialStoreUnavailable());
    expect((await run()).exit).toBe(3);
    expect(service.riskHeaders).toHaveLength(0);
    expect(service.calls.some((route) => route.endsWith("/acknowledge"))).toBe(false);
    expect((await run()).exit).toBe(0);
    expect(service.issued).toBe(1);
    expect(service.exchangeBodies).toHaveLength(1);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
  });

  it("rejects exchange replay even before acknowledgement when the first response was lost", async () => {
    const service = api({ loseFirstExchangeResponse: true });
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("This authorization cannot deliver a key");
    expect(service.issued).toBe(1);
    expect(service.riskHeaders).toHaveLength(0);
    expect(credentials.save).not.toHaveBeenCalled();
    expect((await service.browserResult)?.status).toBe(400);
    expect(service.exchangeBodies).toHaveLength(2);
  });

  it("reuses an existing installation key only when the stored credential matches", async () => {
    savedKey = key;
    const service = api({ existing: true });
    await expect(authorizeGoogle()).resolves.toBe(key);
    expect(service.issued).toBe(0);
    expect(credentials.save).not.toHaveBeenCalled();
    expect((await service.browserResult)?.status).toBe(200);
  });

  it("validates and saves an encrypted existing key before replaying a rejected lookup", async () => {
    savedKey = "stale_local_key";
    const service = api({
      encryptedExisting: true,
      firstRiskError: "invalid_api_key",
      usageAvailable: true,
    });
    const result = await run();
    expect(result.exit).toBe(0);
    expect(service.operation).toBe("check");
    expect(service.issued).toBe(0);
    expect(credentials.save).toHaveBeenCalledWith(key, "google_oauth");
    expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${key}`]);
    expect(result.stderr).toContain("Key source: Existing API key");
    expect(result.stderr).toContain("Monthly quota: 500");
    expect(result.stderr).toContain("Remaining quota: 320");
    expect(result.stderr + result.stdout).not.toContain(key);
  });

  it("resumes on a second machine using the server's temporary access for an existing account key", async () => {
    const service = api({ temporaryAccess: true });
    const result = await run();
    expect(result.exit).toBe(0);
    expect(service.operation).toBe("check");
    expect(service.riskHeaders).toEqual([`Bearer ${accessToken}`]);
    expect(service.issued).toBe(0);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(temporaryAccess.save).toHaveBeenCalledOnce();
    expect(result.stderr + result.stdout).not.toContain(accessToken);
  });

  it("resumes a stale-key lookup using verified temporary access without overwriting the key", async () => {
    savedKey = "stale_local_key";
    const service = api({ temporaryAccess: true, firstRiskError: "api_key_revoked" });
    expect((await run()).exit).toBe(0);
    expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${accessToken}`]);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(temporaryAccess.save).toHaveBeenCalledOnce();
    expect(openAuthorizationBrowser).toHaveBeenCalledOnce();
  });

  it("fits the encrypted delivery journal within Windows Credential Manager's size limit", async () => {
    api({ longEmail: true });
    const result = await run();
    expect(result.exit).toBe(0);
    const writes = vi.mocked(authorizationStorage.save).mock.calls;
    expect(writes).toHaveLength(2);
    // persist() clears the byte arrays after every write. The lengths remain inspectable.
    expect(writes.every(([bytes]) => bytes.byteLength <= 2560)).toBe(true);
  });

  it("requests an existing key eligible for usage during quota sign-in", async () => {
    const service = api({ temporaryAccess: true, usageAvailable: true });
    const result = await runCommand("quota", "--json");
    expect(result.exit).toBe(0);
    expect(service.operation).toBe("usage");
    expect(JSON.parse(result.stdout)).toEqual(usage);
    expect(result.stderr).not.toContain(accessToken);
    expect(service.riskHeaders).toEqual([]);
  });

  it("reports a key limit as authentication with a management and upgrade link", async () => {
    api({ exchangeError: "key_limit_reached" });
    const result = await run("--json");
    expect(result.exit).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: "key_limit_reached", url: expect.any(String), upgradeUrl: expect.any(String) },
    });
    expect(credentials.save).not.toHaveBeenCalled();
  });

  it("opens the key-management path if the matching existing credential was lost", async () => {
    savedKey = "nrs_live_99999999_another_fixture_key";
    const service = api({ existing: true });
    await expect(authorizeGoogle()).rejects.toMatchObject({
      code: "installation_already_authorized",
    });
    expect(service.issued).toBe(0);
    expect(credentials.save).not.toHaveBeenCalled();
    expect((await service.browserResult)?.status).toBe(400);
    expect(pending).toBeNull();
  });

  it("reuses a saved delivery if authorization cleanup failed after acknowledgement", async () => {
    const service = api();
    vi.mocked(authorizationStorage.remove).mockRejectedValueOnce(
      new Error("Temporary storage error"),
    );
    expect((await run()).exit).toBe(0);
    savedKey = null;
    delete process.env.NETRISKSCAN_API_KEY;
    const result = await run();
    expect(result.exit).toBe(0);
    expect(service.issued).toBe(1);
    expect(service.exchangeBodies).toHaveLength(1);
    expect(service.riskHeaders).toHaveLength(2);
    expect(credentials.save).toHaveBeenCalledTimes(2);
  });

  it.each([{ canceled: true }, { expire: true }, { unavailable: true }, { legacyBrowser: true }])(
    "stops before exchange for cancellation, expiry, or an unsupported service (%j)",
    async (options) => {
      const service = api(options);
      const result = await run();
      expect(result.exit).toBe(3);
      expect(service.exchangeBodies).toHaveLength(0);
      expect(service.riskHeaders).toHaveLength(0);
      expect(credentials.save).not.toHaveBeenCalled();
      if (!options.canceled) expect(openAuthorizationBrowser).not.toHaveBeenCalled();
      if (options.unavailable) {
        expect(result.stderr).toContain("has not enabled automatic Google authorization");
        expect(service.calls).toEqual([path]);
      }
    },
  );

  it.each(["api_key_required", "api_key_expired"])(
    "reports an unexpected %s without retrying authentication",
    async (code) => {
      savedKey = "stale_local_key";
      const service = api({ firstRiskError: code, repeatRiskError: true });
      expect((await run("--no-login")).exit).toBe(3);
      expect(service.riskHeaders).toEqual(["Bearer stale_local_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    },
  );

  it.each([{ badCode: true }, { badProof: true }])(
    "rejects invalid exchange proof (%j)",
    async (options) => {
      const service = api(options);
      const result = await run();
      expect(result.exit).toBe(3);
      expect(result.stderr).toContain("NetRiskScan rejected the authorization proof");
      expect(result.stderr).not.toContain(JSON.parse(service.exchangeBodies[0]).authorizationCode);
      expect(credentials.save).not.toHaveBeenCalled();
      expect(service.riskHeaders).toHaveLength(0);
    },
  );

  it.each(["api_key_invalid", "invalid_api_key"])(
    "reports %s without triggering a browser or using another key",
    async (code) => {
      savedKey = "stored_key";
      const service = api({ firstRiskError: code });
      const result = await run("--api-key", "explicit_bad_key", "--json");
      expect(result.exit).toBe(3);
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code, source: "argument", action: expect.stringContaining("--api-key") },
      });
      expect(service.riskHeaders).toEqual(["Bearer explicit_bad_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["quota_exceeded", 429, 5],
    ["subscription_required", 403, 3],
  ] as const)(
    "reports %s without initiating Google authorization",
    async (code, riskStatus, exit) => {
      savedKey = "stored_key";
      const service = api({ firstRiskError: code, riskStatus });
      const result = await run("--json");
      expect(result.exit).toBe(exit);
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code, upgradeUrl: expect.any(String) },
      });
      expect(service.riskHeaders).toEqual(["Bearer stored_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    },
  );

  it("reports quota exhaustion from the response headers and never retries it", async () => {
    savedKey = key;
    const service = api({ firstRiskError: "quota_exhausted", riskStatus: 429 });
    const result = await run("--json");
    expect(result.exit).toBe(5);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: "quota_exhausted",
        plan: "free",
        quota: { limit: 500, used: 500, remaining: 0 },
        resetAt: "2030-01-01T00:00:00.000Z",
        upgradeUrl: "https://www.netriskscan.com/pricing.html?source=cli",
      },
    });
    expect(service.calls).toEqual(["/v1/ip-risk/8.8.8.8"]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });

  it("resumes all original batch inputs in order using one authorization and JSONL", async () => {
    const directory = await mkdtemp(join(tmpdir(), "netriskscan-batch-"));
    try {
      const file = join(directory, "inputs.txt");
      await writeFile(file, "8.8.8.8\n1.1.1.1\n8.8.8.8\n", "utf8");
      const service = api();
      const result = await runCommand("batch", file, "--jsonl", "--concurrency", "2");
      expect(result.exit).toBe(0);
      expect(
        result.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual(["8.8.8.8", "1.1.1.1", "8.8.8.8"].map((ip) => ({ ip, ok: true, result: risk })));
      expect(service.riskHeaders).toEqual(Array(3).fill(`Bearer ${key}`));
      expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
      expect(result.stdout + result.stderr).not.toContain(key);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["invalid_api_key", "api_key_invalid", "api_key_revoked", "api_key_expired"])(
    "leaves a rejected saved key in place (%s) and never starts Google",
    async (code) => {
      savedKey = "stale_deleted_account_key";
      const service = api({ firstRiskError: code });
      const result = await run("--json");
      expect(result.exit).toBe(3);
      expect(JSON.parse(result.stdout)).toMatchObject({ error: { code } });
      expect(result.stdout + result.stderr).not.toContain(savedKey);
      expect(credentials.remove).not.toHaveBeenCalled();
      expect(credentials.save).not.toHaveBeenCalled();
      expect(service.riskHeaders).toEqual(["Bearer stale_deleted_account_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    },
  );

  it("never tries a saved key after the environment key is rejected", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "stale_env_key");
    savedKey = key;
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run("--json");
    expect(result.exit).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: "invalid_api_key",
        source: "environment",
        action: expect.stringContaining("NETRISKSCAN_API_KEY"),
      },
    });
    expect(process.env.NETRISKSCAN_API_KEY).toBe("stale_env_key");
    expect(savedKey).toBe(key);
    expect(service.riskHeaders).toEqual(["Bearer stale_env_key"]);
    expect(credentials.read).not.toHaveBeenCalled();
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid_api_key", 401, false],
    ["api_key_disabled", 403, true],
    ["account_deleted", 403, false],
  ] as const)(
    "recovers explicitly rejected local credentials (%s)",
    async (firstRiskError, riskStatus, riskKeyExpired) => {
      savedKey = "stale_local_key";
      const service = api({ firstRiskError, riskStatus, riskKeyExpired });
      const result = await run();
      expect(result.exit).toBe(0);
      expect(chooseRecovery).toHaveBeenCalledOnce();
      expect(openAuthorizationBrowser).toHaveBeenCalledOnce();
      expect(savedKey).toBe(key);
      expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${key}`]);
      expect(service.calls).toContain("/v1/usage");
    },
  );

  it("preserves the previous credential when replacement validation is refused", async () => {
    savedKey = "stale_local_key";
    const service = api({ firstRiskError: "invalid_api_key", rejectReplacement: true });
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("req_replacement");
    expect(result.stderr).toContain("support");
    expect(savedKey).toBe("stale_local_key");
    expect(credentials.save).not.toHaveBeenCalled();
    expect(openAuthorizationBrowser).toHaveBeenCalledOnce();
    expect(service.riskHeaders).toHaveLength(1);
  });

  it("preserves the previous credential when recovery is declined", async () => {
    vi.mocked(chooseRecovery).mockResolvedValueOnce("exit");
    savedKey = "stale_local_key";
    const service = api({ firstRiskError: "invalid_api_key" });
    expect((await run()).exit).toBe(3);
    expect(service.riskHeaders).toHaveLength(1);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(credentials.save).not.toHaveBeenCalled();
    expect(credentials.remove).not.toHaveBeenCalled();
  });

  it("honors a server-side account ban during Google recovery", async () => {
    savedKey = "stale_local_key";
    const service = api({ firstRiskError: "invalid_api_key", exchangeError: "account_not_active" });
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("inactive");
    expect(service.issued).toBe(0);
    expect(service.riskHeaders).toHaveLength(1);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(savedKey).toBe("stale_local_key");
  });

  it("does not replay successful batch items when recovering rejected and unattempted rows", async () => {
    savedKey = "stale_local_key";
    const directory = await mkdtemp(join(tmpdir(), "netriskscan-batch-recovery-"));
    try {
      const file = join(directory, "ips.txt");
      await writeFile(file, "8.8.8.8\n1.1.1.1\n9.9.9.9\n");
      const service = api({ firstRiskError: "invalid_api_key", rejectRiskAt: 2 });
      const result = await runCommand("batch", file, "--concurrency", "1");
      expect(result.exit).toBe(0);
      expect(chooseRecovery).toHaveBeenCalledOnce();
      expect(service.calls.filter((route) => route.startsWith("/v1/ip-risk/"))).toEqual([
        "/v1/ip-risk/8.8.8.8",
        "/v1/ip-risk/1.1.1.1",
        "/v1/ip-risk/1.1.1.1",
        "/v1/ip-risk/9.9.9.9",
      ]);
      expect(service.riskHeaders).toEqual([
        "Bearer stale_local_key",
        "Bearer stale_local_key",
        `Bearer ${key}`,
        `Bearer ${key}`,
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("validates a hidden manually supplied key and stops after one replay if refused", async () => {
    vi.mocked(chooseRecovery).mockResolvedValueOnce("key");
    vi.mocked(promptForKey).mockResolvedValueOnce(key);
    savedKey = "stale_local_key";
    const service = api({ firstRiskError: "invalid_api_key", repeatRiskError: true });
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("support");
    expect(result.stderr).not.toContain(key);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${key}`]);
  });

  it("forces a verified Google login despite a saved key and an environment override", async () => {
    savedKey = "stale_local_key";
    vi.stubEnv("NETRISKSCAN_API_KEY", "external_test_key");
    const service = api();
    expect((await runCommand("auth", "login", "--force")).exit).toBe(0);
    expect(savedKey).toBe(key);
    expect(openAuthorizationBrowser).toHaveBeenCalledOnce();
    expect(service.calls).toContain("/v1/usage");
    expect(service.riskHeaders).toHaveLength(0);
  });

  it.each([
    "api_key_disabled",
    "account_not_active",
    "account_suspended",
    "unknown_error",
    "scope_not_allowed",
  ])("stops without re-login when account/key is restricted (%s)", async (code) => {
    savedKey = "restricted_key";
    const service = api({ firstRiskError: code, riskStatus: 403 });
    const result = await run();
    expect(result.exit).toBe(code === "unknown_error" ? 4 : 3);
    expect(result.stderr).toContain(code);
    expect(service.riskHeaders).toEqual(["Bearer restricted_key"]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(chooseRecovery).not.toHaveBeenCalled();
    expect(credentials.remove).not.toHaveBeenCalled();
  });

  it("does not open a browser on non-interactive invalid_api_key", async () => {
    savedKey = "stale_local_key";
    const { isInteractive } = await import("../src/utils/browser.js");
    vi.mocked(isInteractive).mockReturnValueOnce(false);
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run("--json");
    expect(result.exit).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ error: { code: "invalid_api_key" } });
    expect(service.riskHeaders).toEqual(["Bearer stale_local_key"]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });

  it("keeps in-flight batch requests on the same key when the server rejects it", async () => {
    savedKey = "stale_batch_key";
    const directory = await mkdtemp(join(tmpdir(), "netriskscan-batch-refused-"));
    try {
      const file = join(directory, "inputs.txt");
      await writeFile(file, "8.8.8.8\n1.1.1.1\n9.9.9.9\n");
      const service = api({ firstRiskError: "invalid_api_key", repeatRiskError: true });
      const result = await runCommand("batch", file, "--jsonl", "--concurrency", "2");
      expect(result.exit).toBe(3);
      expect(
        result.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toMatchObject([
        { ip: "8.8.8.8", ok: false, error: { code: "invalid_api_key" } },
        { ip: "1.1.1.1", ok: false, error: { code: "invalid_api_key" } },
        { ip: "9.9.9.9", ok: false, error: { code: "invalid_api_key", attempted: false } },
      ]);
      expect(service.riskHeaders).toEqual(["Bearer stale_batch_key", "Bearer stale_batch_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not trigger auth recovery on network errors or 503 service errors", async () => {
    savedKey = "valid_key";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const netResult = await run("--max-retries", "0", "--json");
    expect(netResult.exit).toBe(4);
    expect(JSON.parse(netResult.stdout)).toMatchObject({ error: { code: "network_error" } });
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          mockResponse(503, { error: { code: "temporarily_unavailable", message: "Busy" } }),
        ),
    );
    const srvResult = await run("--max-retries", "0", "--json");
    expect(srvResult.exit).toBe(4);
    expect(JSON.parse(srvResult.stdout)).toMatchObject({
      error: { code: "temporarily_unavailable" },
    });
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });
});
