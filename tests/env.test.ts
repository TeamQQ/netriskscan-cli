import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireSession } from "../src/commands/session.js";
import { openBrowser } from "../src/utils/browser.js";
import { credentials } from "../src/utils/credentials.js";
import { mockResponse } from "./helpers.js";

vi.mock("../src/utils/browser.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/browser.js")>()),
  openBrowser: vi.fn(),
}));

vi.mock("../src/utils/credentials.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/credentials.js")>()),
  credentials: { read: vi.fn() },
}));

beforeEach(() => {
  vi.stubEnv("NETRISKSCAN_API_KEY", undefined);
  vi.stubEnv("NETRISKSCAN_BASE_URL", undefined);
  vi.stubEnv("CI", undefined);
  vi.stubEnv("GITHUB_ACTIONS", undefined);
  vi.stubEnv("TF_BUILD", undefined);
  vi.stubGlobal("fetch", vi.fn());
  vi.mocked(credentials.read).mockResolvedValue(null);
  vi.mocked(openBrowser).mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("CLI credential precedence", () => {
  it("uses explicit, environment, and OS keys in that order", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "environment_key");
    vi.mocked(credentials.read).mockResolvedValue("stored_key");
    expect((await requireSession({ apiKey: "explicit_key" })).key).toBe("explicit_key");
    expect((await requireSession({})).key).toBe("environment_key");
    expect(credentials.read).not.toHaveBeenCalled();
    vi.stubEnv("NETRISKSCAN_API_KEY", "");
    expect((await requireSession({})).key).toBe("stored_key");
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("rejects a blank explicit key without falling back", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "environment_key");
    await expect(requireSession({ apiKey: "" })).rejects.toMatchObject({ code: "invalid_api_key" });
    expect(credentials.read).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("does not use the production OS key with a custom API base URL", async () => {
    vi.mocked(credentials.read).mockResolvedValue("stored_key");
    await expect(requireSession({ baseUrl: "https://test.example" })).rejects.toMatchObject({
      code: "api_key_required",
    });
    expect(credentials.read).not.toHaveBeenCalled();
  });

  it("does not retry with the environment after a server rejects an explicit key", async () => {
    vi.stubEnv("NETRISKSCAN_API_KEY", "environment_key");
    vi.mocked(fetch).mockResolvedValue(
      mockResponse(401, {
        error: { code: "invalid_api_key", message: "Rejected explicit_key" },
      }),
    );
    const { client } = await requireSession({ apiKey: "explicit_key" });
    await expect(client.getUsage()).rejects.toMatchObject({
      code: "invalid_api_key",
      message: "Rejected [REDACTED]",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(credentials.read).not.toHaveBeenCalled();
  });

  it("opens the official console only for an interactive missing-key query", async () => {
    const originalInput = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const originalOutput = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    try {
      Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
      Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
      await expect(requireSession({})).rejects.toMatchObject({
        code: "auth_setup_required",
        url: "https://www.netriskscan.com/developer/keys",
      });
      await expect(requireSession({ json: true })).rejects.toMatchObject({
        code: "api_key_required",
      });
      await expect(requireSession({ jsonl: true })).rejects.toMatchObject({
        code: "api_key_required",
      });
      vi.stubEnv("CI", "true");
      await expect(requireSession({})).rejects.toMatchObject({ code: "api_key_required" });
      expect(openBrowser).toHaveBeenCalledTimes(1);
      expect(openBrowser).toHaveBeenCalledWith("keys");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      if (originalInput) Object.defineProperty(process.stdin, "isTTY", originalInput);
      else Reflect.deleteProperty(process.stdin, "isTTY");
      if (originalOutput) Object.defineProperty(process.stdout, "isTTY", originalOutput);
      else Reflect.deleteProperty(process.stdout, "isTTY");
    }
  });
});
