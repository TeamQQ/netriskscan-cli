import { constants, createHash, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCheckCommand } from "../src/commands/check.js";
import { AUTHORIZATION_PAGE, openAuthorizationBrowser } from "../src/utils/browser.js";
import {
  authorizationStorage,
  credentials,
  CredentialStoreUnavailable,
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
  credentials: { read: vi.fn(), save: vi.fn() },
  authorizationStorage: { read: vi.fn(), save: vi.fn(), remove: vi.fn() },
}));
vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => undefined) }));

const key = "nrs_live_fixture_key_this_is_not_a_real_credential";
const risk = {
  requestId: "req_test_cli",
  risk: { index: 92, band: "excellent", assessmentGrade: "complete" },
  flags: {},
  network: {},
};
const path = "/v1/cli/authorization";
let pending: number[] | null;
let savedKey: string | null;

beforeEach(() => {
  pending = null;
  savedKey = null;
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  vi.stubEnv("NETRISKSCAN_BASE_URL", undefined);
  vi.mocked(openAuthorizationBrowser).mockResolvedValue(true);
  vi.mocked(credentials.read).mockImplementation(async () => savedKey);
  vi.mocked(credentials.save).mockImplementation(async (value) => {
    savedKey = value;
  });
  vi.mocked(authorizationStorage.read).mockImplementation(async () => pending);
  vi.mocked(authorizationStorage.save).mockImplementation(async (value) => {
    pending = Array.from(value);
  });
  vi.mocked(authorizationStorage.remove).mockImplementation(async () => {
    pending = null;
    return true;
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
  expire?: boolean;
  slowDown?: boolean;
  loseFirstExchangeResponse?: boolean;
  firstRiskError?: string;
  repeatRiskError?: boolean;
}

function api(options: FixtureOptions = {}) {
  const calls: string[] = [];
  const riskHeaders: (string | null)[] = [];
  const exchangeBodies: string[] = [];
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  let start: Record<string, string> = {};
  let delivered = false;
  let polls = 0;
  let issued = 0;
  let ciphertext: string | undefined;
  const fetch = vi.fn(async (input: string, init: RequestInit) => {
    const route = new URL(input).pathname;
    calls.push(route);
    if (route.startsWith("/v1/ip-risk/")) {
      riskHeaders.push(new Headers(init.headers).get("authorization"));
      if (options.firstRiskError && (riskHeaders.length === 1 || options.repeatRiskError)) {
        return mockResponse(401, {
          error: { code: options.firstRiskError, message: "Access refused." },
        });
      }
      return mockResponse(200, risk);
    }
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(init.redirect).toBe("error");
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    if (route === path) {
      start = body;
      expect(body.transactionId).toMatch(/^[a-f0-9]{32}$/);
      expect(body.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(body.installationId).toBe("1".repeat(32));
      const state = options.badState ? "a".repeat(43) : body.state;
      return mockResponse(200, {
        transactionId: body.transactionId,
        browserUrl: `${AUTHORIZATION_PAGE}#transactionId=${body.transactionId}&state=${state}&purpose=authorization`,
        confirmationCode: createHash("sha256")
          .update(body.state)
          .digest("hex")
          .slice(0, 8)
          .toUpperCase(),
        expiresAt: options.expire ? "2000-01-01T00:00:00Z" : expiresAt,
        intervalSeconds: 5,
      });
    }
    expect(route).toContain(`${path}/${start.transactionId}/`);
    expect(createHash("sha256").update(body.codeVerifier).digest("base64url")).toBe(
      start.codeChallenge,
    );
    expect(body.codeVerifier).not.toBe(start.state);
    if (route.endsWith("/poll")) {
      if (options.badProof) {
        return mockResponse(401, {
          error: { code: "invalid_transaction_proof", message: body.codeVerifier },
        });
      }
      polls++;
      if (polls === 1 && options.slowDown) {
        return mockResponse(429, { error: { code: "slow_down" } }, { "retry-after": "6" });
      }
      if (polls === 1)
        return mockResponse(200, { status: "pending", authorizationCode: null, expiresAt });
      return mockResponse(200, { status: "authorized", authorizationCode: code, expiresAt });
    }
    expect(body.authorizationCode).toBe(code);
    if (route.endsWith("/exchange")) {
      exchangeBodies.push(String(init.body));
      expect(Buffer.from(pending ?? []).toString("utf8")).toContain(code);
      if (options.badCode) {
        return mockResponse(401, { error: { code: "invalid_transaction_proof", message: code } });
      }
      if (delivered) return mockResponse(409, { error: { code: "already_delivered" } });
      if (!ciphertext) {
        ciphertext = publicEncrypt(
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
        if (options.loseFirstExchangeResponse)
          throw new Error("Simulated network disconnect after issuance");
      }
      return mockResponse(200, {
        keyId: "test-key",
        encryptedApiKey: ciphertext,
        encryption: "RSA-OAEP-256",
        expiresAt,
      });
    }
    expect(route.endsWith("/acknowledge")).toBe(true);
    expect(savedKey).toBe(key);
    delivered = true;
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  return {
    calls,
    riskHeaders,
    exchangeBodies,
    get issued() {
      return issued;
    },
  };
}

async function run(...extra: string[]) {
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
  await program.parseAsync(["check", "8.8.8.8", ...extra], { from: "user" });
  return { stdout, stderr, exit: process.exitCode ?? 0 };
}

describe("Google authorization and the original risk command", () => {
  it("waits for approval, decrypts and saves the key before querying, then reuses it", async () => {
    const service = api({ slowDown: true, loseFirstExchangeResponse: true });
    const first = await run("--fail-below", "90");
    expect(first.exit).toBe(0);
    expect(first.stdout).toContain(key);
    expect(first.stdout).toContain("API Key saved successfully.");
    expect(first.stderr).toContain("Confirmation code:");
    expect(first.stderr).not.toContain(key);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(vi.mocked(openAuthorizationBrowser).mock.calls[0]?.[0]).toMatch(
      /^https:\/\/www\.netriskscan\.com\/developer\/cli#/,
    );
    expect(service.calls[0]).toBe(path);
    expect(service.calls.at(-2)).toMatch(/\/acknowledge$/);
    expect(service.calls.at(-1)).toBe("/v1/ip-risk/8.8.8.8");
    expect(service.exchangeBodies).toHaveLength(2);
    expect(service.exchangeBodies[0]).toBe(service.exchangeBodies[1]);
    expect(service.issued).toBe(1);
    expect(service.riskHeaders).toEqual([`Bearer ${key}`]);
    expect(pending).toBeNull();
    delete process.env.NETRISKSCAN_API_KEY;
    const second = await run("--json");
    expect(JSON.parse(second.stdout)).toEqual(risk);
    expect(second.stdout).not.toContain(key);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
    expect(service.exchangeBodies).toHaveLength(2);
  });

  it("prints a safe browser fallback with the same confirmation code and resumes automatically", async () => {
    vi.mocked(openAuthorizationBrowser).mockResolvedValue(false);
    api();
    const result = await run();
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain(AUTHORIZATION_PAGE + "#");
    expect(result.stderr).toContain("Confirmation code:");
    expect(result.stderr).not.toContain(key);
  });

  it("recovers the same encrypted delivery if saving the key failed after exchange", async () => {
    const service = api();
    vi.mocked(credentials.save).mockRejectedValueOnce(new CredentialStoreUnavailable());
    expect((await run()).exit).toBe(3);
    expect(service.riskHeaders).toHaveLength(0);
    expect(service.calls.some((route) => route.endsWith("/acknowledge"))).toBe(false);
    expect((await run()).exit).toBe(0);
    expect(service.issued).toBe(1);
    expect(openAuthorizationBrowser).toHaveBeenCalledTimes(1);
  });

  it("rejects code replay after the server acknowledges key delivery", async () => {
    const service = api();
    vi.mocked(authorizationStorage.remove).mockRejectedValueOnce(
      new Error("Temporary storage error"),
    );
    expect((await run()).exit).toBe(0);
    savedKey = null;
    delete process.env.NETRISKSCAN_API_KEY;
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("This authorization cannot deliver a key");
    expect(service.issued).toBe(1);
    expect(service.riskHeaders).toHaveLength(1);
    expect(credentials.save).toHaveBeenCalledTimes(1);
  });

  it.each([{ badState: true }, { badProof: true }, { expire: true }])(
    "rejects an invalid state, proof, or expiry before exchange (%j)",
    async (options) => {
      const service = api(options);
      expect((await run()).exit).toBe(3);
      expect(service.exchangeBodies).toHaveLength(0);
      expect(service.riskHeaders).toHaveLength(0);
      expect(credentials.save).not.toHaveBeenCalled();
      if (!options.badProof) expect(openAuthorizationBrowser).not.toHaveBeenCalled();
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

  it("rejects an invalid exchange code without saving or starting a query", async () => {
    const service = api({ badCode: true });
    const result = await run();
    expect(result.exit).toBe(3);
    expect(result.stderr).toContain("NetRiskScan rejected the authorization proof");
    expect(result.stderr).not.toContain(JSON.parse(service.exchangeBodies[0]).authorizationCode);
    expect(credentials.save).not.toHaveBeenCalled();
    expect(service.riskHeaders).toHaveLength(0);
  });

  it("reports an invalid explicit key without triggering a browser or using another key", async () => {
    savedKey = "stored_key";
    const service = api({ firstRiskError: "invalid_api_key" });
    const result = await run("--api-key", "explicit_bad_key", "--json");
    expect(result.exit).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: "invalid_api_key", action: expect.stringContaining("auth login") },
    });
    expect(service.riskHeaders).toEqual(["Bearer explicit_bad_key"]);
    expect(openAuthorizationBrowser).not.toHaveBeenCalled();
  });
});
