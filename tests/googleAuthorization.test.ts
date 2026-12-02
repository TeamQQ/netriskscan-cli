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
  openAuthorizationBrowser: vi.fn(),
}));
vi.mock("../src/utils/installation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/installation.js")>()),
  getInstallationId: vi.fn(async () => "1".repeat(32)),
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
  vi.mocked(credentials.read).mockImplementation(async () => savedKey);
  vi.mocked(credentials.save).mockImplementation(async (value) => {
    savedKey = value;
  });
  vi.mocked(credentials.remove).mockImplementation(async () => {
    const had = savedKey !== null;
    savedKey = null;
    return had;
  });
  vi.mocked(authorizationStorage.read).mockImplementation(async () => pending);
  vi.mocked(authorizationStorage.save).mockImplementation(async (value) => {
    pending = Array.from(value);
  });
  vi.mocked(authorizationStorage.remove).mockImplementation(async () => {
    pending = null;
    return true;
  });
  vi.mocked(temporaryAccess.read).mockImplementation(async () => storedAccess);
  vi.mocked(temporaryAccess.save).mockImplementation(async (access) => {
    storedAccess = access;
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
  temporaryAccess?: boolean;
  exchangeError?: "scope_not_allowed" | "no_active_api_key";
  storeUnavailable?: boolean;
  firstRiskError?: string;
  riskStatus?: number;
  riskKeyExpired?: boolean;
  repeatRiskError?: boolean;
}

const accessToken = `nrs_cli_${"t".repeat(120)}`;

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
    if (route === "/v1/usage") return mockResponse(403, { error: { code: "scope_not_allowed" } });
    if (route.startsWith("/v1/ip-risk/")) {
      riskHeaders.push(new Headers(init.headers).get("authorization"));
      if (options.firstRiskError && (riskHeaders.length === 1 || options.repeatRiskError)) {
        return mockResponse(options.riskStatus ?? 401, {
          error: { code: options.firstRiskError, message: "Access refused." },
        }, options.riskKeyExpired ? { "X-NetRiskScan-Key-Expired": "true" } : undefined);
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
      if (!options.storeUnavailable) expect(Buffer.from(pending ?? []).toString("utf8")).toContain(code);
      if (options.badCode || options.badProof) {
        return mockResponse(401, { error: { code: "invalid_transaction_proof", message: code } });
      }
      if (codeUsed) return mockResponse(409, { error: { code: "authorization_code_used" } });
      codeUsed = true;
      if (options.exchangeError) return mockResponse(403, { error: { code: options.exchangeError } });
      if (options.temporaryAccess) return mockResponse(200, {
        status: "access_token", accountEmail: "fixture@example.com", keyId,
        encryptedApiKey: null, encryption: null, expiresAt, accessToken, accessTokenExpiresAt: expiresAt,
      });
      if (options.existing) return mockResponse(200, {
        status: "existing", accountEmail: "fixture@example.com", keyId, encryptedApiKey: null, encryption: null, expiresAt,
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
      issued++;
      if (options.loseFirstExchangeResponse) throw new Error("Simulated network disconnect after issuance");
      return mockResponse(200, {
        status: "issued",
        accountEmail: "fixture@example.com",
        keyId,
        encryptedApiKey: ciphertext,
        encryption: "RSA-OAEP-256",
        expiresAt,
      });
    }
    expect(route.endsWith("/acknowledge")).toBe(true);
    expect(savedKey).toBe(options.temporaryAccess ? null : key);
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
    get operation() { return start.operation; },
    riskHeaders,
    exchangeBodies,
    get browserResult() { return browserResult; },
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
  await program.parseAsync(args, { from: "user" });
  return { stdout, stderr, exit: process.exitCode ?? 0 };
}

const run = (...extra: string[]) => runCommand("check", "8.8.8.8", ...extra);

describe("Google authorization and the original risk command", () => {
  it.each([
    { firstRiskError: "invalid_api_key" },
    { firstRiskError: "api_key_disabled", riskStatus: 403, riskKeyExpired: true },
  ])("resumes the original JSON query with temporary access after a stale environment key (%j)", async (failure) => {
    const stale = "nrs_live_stale_fixture";
    vi.stubEnv("NETRISKSCAN_API_KEY", stale);
    const service = api({ temporaryAccess: true, ...failure });
    const result = await run("--json", "--fail-below", "90");
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(risk);
    expect(service.operation).toBe("check");
    expect(service.riskHeaders).toEqual([`Bearer ${stale}`, `Bearer ${accessToken}`]);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(temporaryAccess.save).toHaveBeenCalledOnce();
    expect(pending).toBeNull();
    for (const secret of [accessToken, service.code]) {
      expect(result.stdout).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
    }
  });

  it("can use temporary access when the OS keyring is unavailable", async () => {
    const unavailable = new CredentialStoreUnavailable();
    vi.mocked(credentials.read).mockRejectedValue(unavailable);
    vi.mocked(authorizationStorage.read).mockRejectedValue(unavailable);
    vi.mocked(authorizationStorage.save).mockRejectedValue(unavailable);
    vi.mocked(temporaryAccess.save).mockRejectedValueOnce(unavailable);
    const service = api({ temporaryAccess: true, storeUnavailable: true });
    const result = await run("--json");
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(risk);
    expect(service.riskHeaders).toEqual([`Bearer ${accessToken}`]);
    expect(credentials.save).not.toHaveBeenCalled();
  });

  it("sets an existing account key's temporary access as the default after auth login", async () => {
    const service = api({ temporaryAccess: true });
    savedKey = key;
    const login = await runCommand("auth", "login");
    expect(login.exit).toBe(0);
    expect(service.operation).toBe("check");
    expect(login.stderr).not.toContain(accessToken);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(savedKey).toBe(key);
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
    expect(first.stderr).toContain(`API Key: ${key}`);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAuthorizationBrowser).mock.calls[0]?.[0]).toMatch(
      /^https:\/\/www\.netriskscan\.com\/developer\/cli\/loopback#/,
    );
    expect(service.calls[0]).toBe(path);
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

  it("opens the key-management path if the matching existing credential was lost", async () => {
    savedKey = "nrs_live_99999999_another_fixture_key";
    const service = api({ existing: true });
    await expect(authorizeGoogle()).rejects.toMatchObject({ code: "installation_already_authorized" });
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
    "recovers from an unexpected %s once",
    async (code) => {
      savedKey = "stale_local_key";
      const service = api({ firstRiskError: code, repeatRiskError: true });
      expect((await run()).exit).toBe(3);
      expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${key}`]);
      expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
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
        error: { code, action: expect.stringContaining("auth login") },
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
    "auto-recovers from saved key %s, saves new key, retries check 8.8.8.8, and reuses new key on next run",
    async (code) => {
      savedKey = "stale_deleted_account_key";
      const service = api({ firstRiskError: code });
      const first = await run();
      expect(first.exit).toBe(0);
      expect(first.stderr).toContain("Opening Google sign-in in your browser...");
      expect(first.stderr).toContain("✓ Google authentication successful");
      expect(first.stderr).toContain("✓ API key saved successfully");
      expect(first.stderr).toContain(`API Key: ${key}`);
      expect(first.stderr).toContain("Retrying IP lookup: 8.8.8.8");
      expect(first.stdout).not.toContain(key);
      expect(credentials.remove).toHaveBeenCalledTimes(1);
      expect(credentials.save).toHaveBeenCalledWith(key);
      expect(savedKey).toBe(key);
      expect(service.riskHeaders).toEqual(["Bearer stale_deleted_account_key", `Bearer ${key}`]);
      expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);

      const second = await run();
      expect(second.exit).toBe(0);
      expect(second.stdout + second.stderr).not.toContain(key);
      expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
      expect(service.riskHeaders).toEqual([
        "Bearer stale_deleted_account_key",
        `Bearer ${key}`,
        `Bearer ${key}`,
      ]);
    },
  );

  it("recovers when NETRISKSCAN_API_KEY is invalid in an interactive terminal without mutating env", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "stale_env_key");
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run();
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain("NETRISKSCAN_API_KEY in your environment is invalid or expired");
    expect(result.stderr).toContain(`API Key: ${key}`);
    expect(process.env.NETRISKSCAN_API_KEY).toBe("stale_env_key");
    expect(savedKey).toBe(key);
    expect(service.riskHeaders).toEqual(["Bearer stale_env_key", `Bearer ${key}`]);
  });

  it("reuses the valid saved key when the environment key is rejected", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "stale_env_key");
    savedKey = key;
    const service = api({ firstRiskError: "invalid_api_key" });

    const result = await run("--json");

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(risk);
    expect(result.stderr).not.toContain(key);
    expect(service.riskHeaders).toEqual(["Bearer stale_env_key", `Bearer ${key}`]);
    expect(service.exchangeBodies).toHaveLength(0);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
    expect(credentials.save).not.toHaveBeenCalled();
  });

  it("does not silently switch accounts when --api-key is explicitly passed in interactive mode", async () => {
    savedKey = "stored_key";
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run("--api-key", "explicit_bad_key");
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("invalid_api_key");
    expect(service.riskHeaders).toEqual(["Bearer explicit_bad_key"]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });

  it("preserves valid JSON stdout during interactive invalid_api_key recovery", async () => {
    savedKey = "stale_local_key";
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run("--json");
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(risk);
    expect(result.stdout).not.toContain(key);
    expect(result.stderr).not.toContain(key);
    expect(service.riskHeaders).toEqual(["Bearer stale_local_key", `Bearer ${key}`]);
  });

  it.each(["api_key_disabled", "account_not_active", "account_suspended"])(
    "stops without re-login when account/key is restricted (%s)",
    async (code) => {
      savedKey = "restricted_key";
      const service = api({ firstRiskError: code, riskStatus: 403 });
      const result = await run("--json");
      expect(result.exit).toBe(3);
      expect(JSON.parse(result.stdout)).toMatchObject({ error: { code } });
      expect(service.riskHeaders).toEqual(["Bearer restricted_key"]);
      expect(openAuthorizationBrowser).not.toHaveBeenCalled();
      expect(credentials.remove).not.toHaveBeenCalled();
    },
  );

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

  it("deduplicates concurrent invalid_api_key recovery in batch mode", async () => {
    savedKey = "stale_batch_key";
    const directory = await mkdtemp(join(tmpdir(), "netriskscan-batch-recover-"));
    try {
      const file = join(directory, "inputs.txt");
      await writeFile(file, "8.8.8.8\n1.1.1.1\n9.9.9.9\n", "utf8");
      const baseService = api();
      const origFetch = globalThis.fetch;
      let batchCalls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string, init: RequestInit) => {
          const url = new URL(input);
          if (url.pathname.startsWith("/v1/ip-risk/")) {
            batchCalls += 1;
            const auth = new Headers(init.headers).get("authorization");
            if (auth === "Bearer stale_batch_key") {
              return mockResponse(401, {
                error: { code: "invalid_api_key", message: "Invalid API key." },
              });
            }
          }
          return origFetch(input, init);
        }),
      );
      const result = await runCommand("batch", file, "--jsonl", "--concurrency", "3");
      expect(result.exit).toBe(0);
      expect(
        result.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual(["8.8.8.8", "1.1.1.1", "9.9.9.9"].map((ip) => ({ ip, ok: true, result: risk })));
      expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
      expect(baseService.issued).toBe(1);
      expect(batchCalls).toBe(6);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not trigger auth recovery on network errors or 503 service errors", async () => {
    savedKey = "valid_key";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );
    const netResult = await run("--max-retries", "0", "--json");
    expect(netResult.exit).toBe(4);
    expect(JSON.parse(netResult.stdout)).toMatchObject({ error: { code: "network_error" } });
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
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
