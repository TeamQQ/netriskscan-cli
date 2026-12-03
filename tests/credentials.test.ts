import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials } from "../src/utils/credentials.js";
import { resolveApiKey } from "../src/commands/session.js";

describe.skipIf(process.platform !== "linux")("headless credential file", () => {
  let machine: string;
  let secondMachine: string;
  const fixture = "nrs_live_00000000_headless_fixture_key";

  beforeEach(async () => {
    machine = await mkdtemp(join(tmpdir(), "netriskscan-home-"));
    secondMachine = await mkdtemp(join(tmpdir(), "netriskscan-home-"));
    for (const name of [
      "NETRISKSCAN_API_KEY",
      "NETRISKSCAN_BASE_URL",
      "DBUS_SESSION_BUS_ADDRESS",
      "XDG_RUNTIME_DIR",
      "DISPLAY",
      "WAYLAND_DISPLAY",
    ])
      vi.stubEnv(name, undefined);
    vi.stubEnv("HOME", machine);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all([
      rm(machine, { recursive: true, force: true }),
      rm(secondMachine, { recursive: true, force: true }),
    ]);
  });

  it("restricts the file and directory, keeps concurrent writes whole, and deletes only on this machine", async () => {
    expect(await credentials.save(fixture)).toBe("credential_file");
    const directory = join(machine, ".netriskscan", "credentials");
    const path = join(directory, "developer-api-key");
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const contenders = [fixture, fixture + "_replacement"];
    await Promise.all(contenders.map((key) => credentials.save(key)));
    const record = JSON.parse(JSON.parse(await readFile(path, "utf8")));
    expect(contenders).toContain(record.key);
    expect(record).toMatchObject({ version: 1, origin: "manual" });
    expect(await readdir(directory)).toEqual(["developer-api-key"]);
    await credentials.save(fixture);

    vi.stubEnv("HOME", secondMachine);
    expect(await resolveApiKey({})).toMatchObject({ selected: null, localConfigStatus: "missing" });
    await credentials.save(fixture);
    vi.stubEnv("HOME", machine);
    expect(await credentials.remove()).toBe(true);
    expect(await resolveApiKey({})).toMatchObject({ selected: null, localConfigStatus: "missing" });
    vi.stubEnv("HOME", secondMachine);
    expect(await resolveApiKey({})).toMatchObject({
      localConfigStatus: "read",
      selected: { key: fixture, source: "credential_file", savedByGoogle: false },
    });
  });

  it("returns a configuration error for unsafe permissions or damaged content", async () => {
    await credentials.save(fixture);
    const path = join(machine, ".netriskscan", "credentials", "developer-api-key");
    await chmod(path, 0o644);
    await expect(resolveApiKey({})).rejects.toMatchObject({ code: "invalid_credential_store" });
    await chmod(path, 0o600);
    await writeFile(path, "damaged");
    await expect(resolveApiKey({})).rejects.toMatchObject({ code: "invalid_credential_store" });
    expect(await resolveApiKey({ apiKey: fixture })).toMatchObject({
      localConfigStatus: "not_read",
      selected: { source: "argument", explicitlyProvided: true, savedByGoogle: false },
    });
    expect(await credentials.remove()).toBe(true);
    expect(await resolveApiKey({})).toMatchObject({ selected: null });
  });

  it("reads a v2.4.0 file in place and records provenance only after replacement", async () => {
    await credentials.save(fixture);
    const path = join(machine, ".netriskscan", "credentials", "developer-api-key");
    await writeFile(path, JSON.stringify(fixture));
    expect(await resolveApiKey({})).toMatchObject({
      localConfigStatus: "read",
      selected: { key: fixture, source: "credential_file", savedByGoogle: "unknown" },
    });
    expect(JSON.parse(await readFile(path, "utf8"))).toBe(fixture);
    const replacement = fixture + "_recovered";
    await credentials.save(replacement, "google_oauth");
    expect(await resolveApiKey({})).toMatchObject({
      selected: { key: replacement, source: "credential_file", savedByGoogle: true },
    });
  });

  it.each(["", "  ", "null", "undefined"])(
    "treats the historical placeholder %j as absent",
    async (placeholder) => {
      await credentials.save(fixture);
      const path = join(machine, ".netriskscan", "credentials", "developer-api-key");
      await writeFile(path, JSON.stringify(placeholder));
      expect(await resolveApiKey({})).toMatchObject({
        selected: null,
        localConfigStatus: "missing",
      });
    },
  );
});
