import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rearmQuotaWarnings, warnAboutQuota } from "../src/utils/quotaWarnings.js";

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  homedir: vi.fn(),
}));

let home: string;
const units = (used: number) => ({ limit: 5000, used, remaining: 5000 - used });
const testKey = "nrs_live_quota_test_key_only";

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "netriskscan-quota-warnings-"));
  vi.mocked(homedir).mockReturnValue(home);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

it("uses the server totals at the 80% and 95% thresholds and deduplicates across lookups", async () => {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await warnAboutQuota(testKey, units(3999));
  expect(stderr).not.toHaveBeenCalled();
  await Promise.all([warnAboutQuota(testKey, units(4000)), warnAboutQuota(testKey, units(4000))]);
  await warnAboutQuota(testKey, units(4749));
  expect(stderr).toHaveBeenCalledTimes(1);
  expect(String(stderr.mock.calls[0]?.[0])).toContain("1,000");
  await warnAboutQuota(testKey, units(4750));
  expect(stderr).toHaveBeenCalledTimes(2);
  expect(String(stderr.mock.calls[1]?.[0])).toContain("almost exhausted");
  expect(String(stderr.mock.calls[1]?.[0])).toContain("250");
  expect((await readdir(join(home, ".netriskscan", "quota-warnings"))).join(" ")).not.toContain(
    testKey,
  );
});

it("rearms warnings after a server-reported period moves past the saved marker", async () => {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  await warnAboutQuota(testKey, units(4750));
  await rearmQuotaWarnings(testKey, units(4750), new Date(Date.now() + 60_000).toISOString());
  await warnAboutQuota(testKey, units(4750));
  expect(stderr).toHaveBeenCalledTimes(2);
});
