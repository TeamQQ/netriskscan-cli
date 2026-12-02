import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBatchCommand } from "../src/commands/batch.js";
import { ExitCode } from "../src/utils/exitCode.js";
import { mockResponse } from "./helpers.js";

const dir = mkdtempSync(join(tmpdir(), "netriskscan-batch-"));
const originalKey = process.env.NETRISKSCAN_API_KEY;

function ipsFile(...ips: string[]): string {
  const file = join(dir, `ips-${ips.length}-${ips[0]}.txt`);
  writeFileSync(file, `${ips.join("\n")}\n`, "utf8");
  return file;
}

function riskBody(): Record<string, unknown> {
  return {
    requestId: "req_abc12345678",
    risk: { index: 96, band: "excellent", assessmentGrade: "complete" },
    network: {
      type: "public_infrastructure",
      connectionType: "direct",
      asn: "AS15169",
      organization: "Google LLC",
    },
    flags: { proxy: false, vpn: false, tor: false, datacenter: true, scanner: null, abuse: false },
  };
}

/** Runs the real command wiring and returns whatever it wrote to stdout, colour codes stripped. */
async function runBatch(args: string[]): Promise<string> {
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  const program = new Command();
  program.exitOverride();
  registerBatchCommand(program);
  await program.parseAsync(args, { from: "user" });
  // eslint-disable-next-line no-control-regex
  return out.replace(/\[[0-9;]*m/g, "");
}

describe("authenticated batch", () => {
  beforeEach(() => {
    process.env.NETRISKSCAN_API_KEY = "test_batch_key";
    process.exitCode = undefined;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    if (originalKey === undefined) delete process.env.NETRISKSCAN_API_KEY;
    else process.env.NETRISKSCAN_API_KEY = originalKey;
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("requires Bearer auth for every IP", async () => {
    const fetchMock = vi.mocked(fetch).mockResolvedValue(mockResponse(200, riskBody()));
    const out = await runBatch(["batch", ipsFile("8.8.8.8")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer test_batch_key",
    });
    expect(out).toContain("1 succeeded, 0 failed");
    expect(process.exitCode).toBe(ExitCode.Success);
  });

  it("preserves successful items and skips unstarted risk requests after monthly quota exhaustion", async () => {
    const fetchMock = vi
      .mocked(fetch)
      .mockResolvedValueOnce(mockResponse(200, riskBody()))
      .mockResolvedValueOnce(
        mockResponse(
          429,
          { error: { code: "quota_exceeded", message: "API quota exceeded." } },
          {
            "x-quota-limit": "5000",
            "x-quota-used": "5000",
            "x-quota-remaining": "0",
            "retry-after": "3600",
          },
        ),
      )
      .mockResolvedValueOnce(
        mockResponse(403, { error: { code: "scope_not_allowed", message: "No usage scope." } }),
      );
    const result = await runBatch([
      "batch",
      ipsFile("8.8.8.8", "1.1.1.1", "9.9.9.9"),
      "--concurrency",
      "1",
      "--jsonl",
    ]);
    const rows = result
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows[0]).toMatchObject({ ok: true, result: riskBody() });
    expect(rows[1]).toMatchObject({
      ok: false,
      error: { code: "quota_exceeded", quota: { limit: 5000, remaining: 0 } },
    });
    expect(rows[2]).toMatchObject({
      ok: false,
      error: { code: "quota_exceeded", attempted: false },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.netriskscan.com/v1/ip-risk/8.8.8.8",
      "https://api.netriskscan.com/v1/ip-risk/1.1.1.1",
      "https://api.netriskscan.com/v1/usage",
    ]);
    expect(process.exitCode).toBe(ExitCode.RateLimitOrQuota);
  });

  it("does not impose a local cap on how many IPs may be submitted", async () => {
    // A fresh Response per call: a body can only be read once.
    const fetchMock = vi
      .mocked(fetch)
      .mockImplementation(() => Promise.resolve(mockResponse(200, riskBody())));
    const many = Array.from({ length: 40 }, (_, i) => `10.0.0.${i + 1}`);

    const out = await runBatch(["batch", ipsFile(...many), "--concurrency", "20"]);

    expect(fetchMock).toHaveBeenCalledTimes(40);
    expect(out).toContain("40 succeeded, 0 failed");
  });

  function residentialProxyBody(): Record<string, unknown> {
    return {
      requestId: "req_abc12345678",
      risk: { index: 61, band: "fair", assessmentGrade: "complete" },
      network: { type: "residential", connectionType: "proxy", asn: "AS1", organization: "ISP" },
      flags: {
        proxy: true,
        proxyType: "residential_proxy",
        vpn: false,
        tor: false,
        datacenter: false,
        scanner: false,
        abuse: false,
        searchCrawler: false,
        searchCrawlerName: null,
      },
    };
  }

  it("includes Proxy Type and Crawler columns in the human table", async () => {
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, residentialProxyBody()));

    const table = await runBatch(["batch", ipsFile("5.6.7.8")]);

    expect(table).toContain("Proxy Type");
    expect(table).toContain("Residential");
    expect(table).toContain("Crawler");
  });

  it("carries proxyType, searchCrawler and searchCrawlerName through JSONL output", async () => {
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, residentialProxyBody()));

    const jsonl = await runBatch(["batch", ipsFile("5.6.7.9"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as { result: { flags: Record<string, unknown> } };

    expect(line.result.flags.proxyType).toBe("residential_proxy");
    expect(line.result.flags.searchCrawler).toBe(false);
    expect(line.result.flags.searchCrawlerName).toBeNull();
  });

  it("prints no anonymous summary when the server reported no anonymous usage", async () => {
    vi.mocked(fetch).mockResolvedValue(
      mockResponse(200, {
        requestId: "req_abc12345678",
        risk: { index: 96, band: "excellent", assessmentGrade: "complete" },
        network: { type: "residential", connectionType: "isp", asn: "AS1", organization: "ISP" },
        flags: {
          proxy: false,
          vpn: false,
          tor: false,
          datacenter: false,
          scanner: false,
          abuse: false,
        },
      }),
    );

    const out = await runBatch(["batch", ipsFile("2.2.2.2")]);

    expect(out).not.toContain("Anonymous trial");
    expect(out).toContain("1 succeeded, 0 failed");
  });

  function p0Body(): Record<string, unknown> {
    return {
      requestId: "req_abc12345678",
      risk: {
        index: 42,
        band: "poor",
        assessmentGrade: "complete",
        reasons: [
          { code: "RESIDENTIAL_PROXY_DETECTED", category: "anonymity", severity: "high" },
          { code: "NEW_FUTURE_NETWORK_SIGNAL", category: "future_category", severity: "info" },
        ],
      },
      network: {
        type: "residential",
        connectionType: "proxied",
        asn: "AS123",
        organization: "Example ISP",
      },
      location: {
        countryCode: "US",
        country: "United States",
        regionCode: "CA",
        region: "California",
        city: "Los Angeles",
        timeZone: "America/Los_Angeles",
      },
      flags: {
        proxy: true,
        proxyType: "residential_proxy",
        vpn: false,
        tor: false,
        datacenter: false,
        scanner: false,
        abuse: false,
      },
    };
  }

  /**
   * JSONL is passthrough: the envelope is the CLI's, everything under `result` is the server's
   * response verbatim - including reason codes in their raw machine form, never the human labels
   * the default table and `check` print.
   */
  it("carries location and risk.reasons through JSONL untouched", async () => {
    const body = p0Body();
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, body));

    const jsonl = await runBatch(["batch", ipsFile("5.6.7.10"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as { ip: string; ok: boolean; result: unknown };

    expect(line.ip).toBe("5.6.7.10");
    expect(line.ok).toBe(true);
    expect(line.result).toEqual(body);
    expect(jsonl).toContain("RESIDENTIAL_PROXY_DETECTED");
    expect(jsonl).toContain("NEW_FUTURE_NETWORK_SIGNAL");
    expect(jsonl).not.toContain("Residential Proxy Detected");
  });

  /**
   * The table stays readable: P0 adds no Country/Region/City/Reason columns, and the full data is
   * reached through --jsonl instead.
   */
  it("does not widen the default table with location or reason columns", async () => {
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, p0Body()));

    const table = await runBatch(["batch", ipsFile("5.6.7.11")]);

    expect(table).toContain("Proxy Type");
    expect(table).not.toContain("Country");
    expect(table).not.toContain("City");
    expect(table).not.toContain("Reason");
    expect(table).not.toContain("Severity");
    expect(table).toContain("1 succeeded, 0 failed");
  });

  /** An old server sends neither key; the batch must behave exactly as it always did. */
  it("renders a legacy response with no location or reasons unchanged", async () => {
    const legacy = {
      requestId: "req_oldserver",
      risk: { index: 95, band: "excellent", assessmentGrade: "complete" },
      network: {
        type: "residential",
        connectionType: "direct",
        asn: "AS123",
        organization: "ISP",
      },
      flags: {
        proxy: false,
        vpn: false,
        tor: false,
        datacenter: false,
        scanner: false,
        abuse: false,
      },
    };
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, legacy));

    const jsonl = await runBatch(["batch", ipsFile("5.6.7.12"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as { result: Record<string, unknown> };

    expect(line.result).toEqual(legacy);
    expect(line.result.location).toBeUndefined();
    expect(jsonl).not.toContain("undefined");
    expect(process.exitCode).toBe(ExitCode.Success);
  });

  /** The Schema 1.6.0 shape: network domain/range plus the five extended geolocation fields. */
  function schema160Body(): Record<string, unknown> {
    return {
      requestId: "req_schema160",
      risk: { index: 96, band: "excellent", assessmentGrade: "complete" },
      network: {
        type: "public_infrastructure",
        connectionType: "direct",
        asn: "AS15169",
        organization: "Google LLC",
        domain: "google.com",
        range: "142.250.190.64/26",
      },
      location: {
        countryCode: "US",
        country: "United States",
        regionCode: "IL",
        region: "Illinois",
        city: "Chicago",
        timeZone: "America/Chicago",
        continentCode: "NA",
        continent: "North America",
        postalCode: "60666",
        latitude: 41.8781,
        longitude: -87.6298,
      },
      flags: {
        proxy: false,
        vpn: false,
        tor: false,
        datacenter: true,
        scanner: null,
        abuse: false,
      },
      usage: {
        mode: "anonymous",
        dailyLimit: 30,
        used: 8,
        remaining: 22,
        resetAt: "2026-08-29T00:00:00Z",
      },
    };
  }

  /** JSONL stays passthrough: all seven fields ride under `result` exactly as the server sent them. */
  it("carries all seven schema 1.6.0 fields through JSONL untouched", async () => {
    const body = schema160Body();
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, body));

    const jsonl = await runBatch(["batch", ipsFile("142.250.190.78"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as {
      ip: string;
      ok: boolean;
      result: {
        network: { domain: string; range: string };
        location: { postalCode: string; latitude: number; longitude: number };
      };
    };

    expect(line.ip).toBe("142.250.190.78");
    expect(line.ok).toBe(true);
    expect(line.result).toEqual(body);
    expect(line.result.network.domain).toBe("google.com");
    expect(line.result.network.range).toBe("142.250.190.64/26");
    expect(line.result.location.postalCode).toBe("60666");
    expect(line.result.location.latitude).toBe(41.8781);
    expect(line.result.location.longitude).toBe(-87.6298);
    // Machine-readable stream only: no table, no summary, no colour.
    expect(jsonl).not.toContain("Anonymous trial");
    expect(jsonl).not.toContain("succeeded,");
    // eslint-disable-next-line no-control-regex
    expect(jsonl).not.toMatch(/\u001b\[/);
    expect(process.exitCode).toBe(ExitCode.Success);
  });

  /** An anycast address has no node position: null must stay null, never 0, false or "". */
  it("preserves anycast nulls in JSONL without coercing them", async () => {
    const body = schema160Body();
    (body.network as Record<string, unknown>).range = "8.8.8.0/24";
    Object.assign(body.location as Record<string, unknown>, {
      regionCode: null,
      region: null,
      city: null,
      timeZone: null,
      postalCode: null,
      latitude: null,
      longitude: null,
    });
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, body));

    const jsonl = await runBatch(["batch", ipsFile("8.8.8.8"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as { result: Record<string, unknown> };
    const location = line.result.location as Record<string, unknown>;

    expect(line.result).toEqual(body);
    expect(location.latitude).toBeNull();
    expect(location.longitude).toBeNull();
    expect(location.postalCode).toBeNull();
    expect(jsonl).toContain('"latitude":null');
    expect(jsonl).not.toContain('"latitude":0');
    expect(jsonl).not.toContain('"latitude":false');
    expect(jsonl).not.toContain('"latitude":""');
  });

  /** An old server omits the keys; JSONL must not synthesize them, zero-filled or otherwise. */
  it("adds none of the seven keys in JSONL for a server that predates them", async () => {
    const legacy = {
      requestId: "req_oldserver",
      risk: { index: 95, band: "excellent", assessmentGrade: "complete" },
      network: {
        type: "residential",
        connectionType: "direct",
        asn: "AS123",
        organization: "ISP",
      },
      location: {
        countryCode: "US",
        country: "United States",
        regionCode: "CA",
        region: "California",
        city: "Los Angeles",
        timeZone: "America/Los_Angeles",
      },
      flags: {
        proxy: false,
        vpn: false,
        tor: false,
        datacenter: false,
        scanner: false,
        abuse: false,
      },
    };
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, legacy));

    const jsonl = await runBatch(["batch", ipsFile("5.6.7.13"), "--jsonl"]);
    const line = JSON.parse(jsonl.trim()) as {
      result: { network: Record<string, unknown>; location: Record<string, unknown> };
    };

    expect(line.result).toEqual(legacy);
    expect(line.result.network).not.toHaveProperty("domain");
    expect(line.result.network).not.toHaveProperty("range");
    for (const key of ["continentCode", "continent", "postalCode", "latitude", "longitude"]) {
      expect(line.result.location).not.toHaveProperty(key);
    }
  });

  /** One refused IP never drops or mutates the successful items' new fields. */
  it("keeps successful items' schema 1.6.0 fields intact when another IP fails", async () => {
    const body = schema160Body();
    const fetchMock = vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      return Promise.resolve(
        url.endsWith("5.6.7.14")
          ? mockResponse(200, body)
          : mockResponse(401, {
              error: { code: "invalid_api_key", message: "bad key", requestId: "req_1" },
            }),
      );
    });

    const jsonl = await runBatch([
      "batch",
      ipsFile("5.6.7.14", "5.6.7.15", "not-an-ip"),
      "--concurrency",
      "1",
      "--jsonl",
    ]);
    const lines = jsonl
      .trim()
      .split("\n")
      .map(
        (l) =>
          JSON.parse(l) as { ip: string; ok: boolean; result?: unknown; error?: { code: string } },
      );

    expect(lines).toHaveLength(3);
    expect(lines[0].ok).toBe(true);
    expect(lines[0].result).toEqual(body);
    expect(lines[1].ok).toBe(false);
    expect(lines[1].error?.code).toBe("invalid_api_key");
    expect(lines[2].ok).toBe(false);
    expect(lines[2].error?.code).toBe("invalid_ip");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(process.exitCode).toBe(ExitCode.AuthError);
  });

  /** The table stays narrow: the seven fields are reached through --jsonl, not new columns. */
  it("does not widen the default table with the schema 1.6.0 fields", async () => {
    vi.mocked(fetch).mockResolvedValue(mockResponse(200, schema160Body()));

    const table = await runBatch(["batch", ipsFile("5.6.7.16")]);

    expect(table).toContain("1 succeeded, 0 failed");
    expect(table).not.toContain("google.com");
    expect(table).not.toContain("142.250.190.64/26");
    expect(table).not.toContain("Continent");
    expect(table).not.toContain("Postal");
    expect(table).not.toContain("Coordinates");
  });
});
