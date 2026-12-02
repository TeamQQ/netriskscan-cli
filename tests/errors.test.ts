import { afterEach, describe, expect, it, vi } from "vitest";
import { commandFailure, reportFailure } from "../src/output/errors.js";
import { NetRiskScanApiError, NetRiskScanNetworkError } from "../src/client/errors.js";
import { ExitCode } from "../src/utils/exitCode.js";

afterEach(() => vi.restoreAllMocks());

describe("CLI errors", () => {
  it.each(["quota_exceeded", "monthly_quota_exceeded"])(
    "keeps %s distinct and emits an upgrade URL",
    (code) => {
      const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const failure = commandFailure(
        new NetRiskScanApiError("API quota exceeded.", {
          code,
          status: 429,
          quota: { limit: 5000, used: 5000, remaining: 0 },
          quotaResetAt: "2027-01-01T00:00:00Z",
        }),
      );
      expect(failure.exitCode).toBe(ExitCode.RateLimitOrQuota);
      reportFailure(failure, { json: true });
      expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toMatchObject({
        error: {
          code,
          quota: { limit: 5000, used: 5000, remaining: 0 },
          resetAt: "2027-01-01T00:00:00Z",
          upgradeUrl: "https://www.netriskscan.com/pricing.html",
        },
      });
    },
  );

  it("uses a separate JSON error code for a network failure", () => {
    const failure = commandFailure(
      new NetRiskScanNetworkError("timeout", { requestId: "req_test_network" }),
    );
    expect(failure).toMatchObject({
      exitCode: ExitCode.ApiError,
      info: { code: "network_error", requestId: "req_test_network" },
    });
  });
});
