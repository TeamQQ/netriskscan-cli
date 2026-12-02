import { createHash } from "node:crypto";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { QuotaInfo } from "../client/types.js";
import { formatNumber, row } from "../output/format.js";
import { WEB_PAGES } from "./browser.js";

const WARNING_LEVELS = [80, 95] as const;

export function quotaUsagePercent(quota: QuotaInfo): number | undefined {
  const { limit, used } = quota;
  return limit !== undefined && limit > 0 && used !== undefined ? (used / limit) * 100 : undefined;
}

function marker(key: string, limit: number, level: number): string {
  const fingerprint = createHash("sha256").update(key).digest("hex");
  return join(homedir(), ".netriskscan", "quota-warnings", `${fingerprint}-${limit}-${level}`);
}

export async function rearmQuotaWarnings(
  key: string,
  quota: QuotaInfo,
  periodStart?: string,
): Promise<void> {
  const { limit } = quota;
  const percent = quotaUsagePercent(quota);
  if (limit === undefined || percent === undefined) return;
  const start = periodStart ? Date.parse(periodStart) : NaN;
  await Promise.all(
    WARNING_LEVELS.map(async (level) => {
      const path = marker(key, limit, level);
      try {
        if (percent < level || (Number.isFinite(start) && (await stat(path)).mtimeMs < start)) {
          await unlink(path);
        }
      } catch {
        // Missing or inaccessible warning metadata never changes the query outcome.
      }
    }),
  );
}

export async function warnAboutQuota(key: string, quota: QuotaInfo): Promise<void> {
  const { limit, used, remaining } = quota;
  const percent = quotaUsagePercent(quota);
  if (limit === undefined || used === undefined || remaining === undefined || percent === undefined)
    return;
  await rearmQuotaWarnings(key, quota);
  let warnedAt: number | undefined;
  for (const level of WARNING_LEVELS) {
    if (percent < level) break;
    const path = marker(key, limit, level);
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, "", { flag: "wx", mode: 0o600 });
      warnedAt = level;
    } catch {
      // Exclusive creation deduplicates concurrent invocations. Skip on an unavailable store.
    }
  }
  if (warnedAt === undefined) return;
  process.stderr.write(
    [
      "",
      warnedAt === WARNING_LEVELS[1]
        ? "Monthly API quota almost exhausted."
        : "Monthly API quota warning.",
      row("Usage", `${formatNumber(used)} / ${formatNumber(limit)}`),
      row("Remaining", formatNumber(remaining)),
      "For more quota, run npx netriskscan-cli upgrade",
      WEB_PAGES.plans,
      "",
    ].join("\n") + "\n",
  );
}
