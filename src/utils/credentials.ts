import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { AsyncEntry } from "@napi-rs/keyring";
import { CliError } from "../output/errors.js";
import { ExitCode } from "./exitCode.js";

export class CredentialStoreUnavailable extends CliError {
  constructor() {
    super(
      "credential_store_unavailable",
      "The OS credential store is unavailable. Unlock it or supply NETRISKSCAN_API_KEY.",
      ExitCode.AuthError,
    );
  }
}

const maxSecretBytes = 32 * 1024;
type Storage = "os_credential_store" | "credential_file";
const supportsFile = process.platform === "linux" || process.platform === "darwin";

function storageError(): CliError {
  return new CliError(
    "invalid_credential_store",
    "The local credential file is unreadable, unsafe, or damaged. Check permissions or remove the affected file from ~/.netriskscan/credentials and configure the key again.",
    ExitCode.AuthError,
  );
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function privateDirectory(create: boolean): Promise<string | null> {
  const home = homedir();
  if (!isAbsolute(home)) throw storageError();
  const parent = join(home, ".netriskscan");
  const directory = join(parent, "credentials");
  for (const path of [parent, directory]) {
    if (create) {
      await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    const info = await lstat(path).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (!info) return null;
    const forbiddenMode = path === directory ? 0o077 : 0o022;
    if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & forbiddenMode) {
      throw storageError();
    }
  }
  return directory;
}

// An existing fallback record is authoritative. A null record after deletion
// suppresses a previous native credential even if a locked keyring later returns.
async function readFileSecret(name: string): Promise<{ secret: string | null } | undefined> {
  if (!supportsFile) return undefined;
  try {
    const directory = await privateDirectory(false);
    if (!directory) return undefined;
    const file = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!file) return undefined;
    try {
      const info = await file.stat();
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        info.mode & 0o077 ||
        info.size > maxSecretBytes
      )
        throw storageError();
      const record: unknown = JSON.parse(await file.readFile("utf8"));
      if (record === null || typeof record === "string") return { secret: record };
      throw storageError();
    } finally {
      await file.close();
    }
  } catch {
    throw storageError();
  }
}

async function writeFileSecret(name: string, secret: string | null): Promise<void> {
  try {
    const directory = await privateDirectory(true);
    if (!directory) throw storageError();
    const temporary = join(directory, randomUUID() + ".tmp");
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify(secret), "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, join(directory, name));
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  } catch {
    throw storageError();
  }
}

async function useStore<T>(
  name: string,
  operation: (entry: AsyncEntry, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  try {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    const entry = new AsyncEntry("netriskscan-cli", name, {
      linux: { store: "secret-service" },
    });
    return await operation(entry, AbortSignal.timeout(2_000));
  } catch {
    throw new CredentialStoreUnavailable();
  }
}

function hasNoLinuxDesktopStore(): boolean {
  return (
    process.platform === "linux" &&
    !process.env.DBUS_SESSION_BUS_ADDRESS &&
    !process.env.XDG_RUNTIME_DIR &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  );
}

function secretEntry(name: string, binary = false) {
  return {
    async read(): Promise<{ secret: string | null; storage: Storage }> {
      const file = await readFileSecret(name);
      if (file) return { secret: file.secret, storage: "credential_file" };
      if (hasNoLinuxDesktopStore()) return { secret: null, storage: "os_credential_store" };
      const secret = await useStore(name, async (entry, signal) => {
        if (!binary) return entry.getPassword(signal);
        const bytes = await entry.getSecret(signal);
        return bytes === null ? null : Buffer.from(bytes).toString("utf8");
      });
      return { secret, storage: "os_credential_store" };
    },
    async save(secret: string): Promise<Storage> {
      if (!(await readFileSecret(name)) && !hasNoLinuxDesktopStore()) {
        try {
          await useStore(name, (entry, signal) =>
            binary
              ? entry.setSecret(Buffer.from(secret), signal)
              : entry.setPassword(secret, signal),
          );
          return "os_credential_store";
        } catch (error) {
          if (!supportsFile || !(error instanceof CredentialStoreUnavailable)) throw error;
        }
      }
      await writeFileSecret(name, secret);
      return "credential_file";
    },
    async remove(): Promise<boolean> {
      const file = await readFileSecret(name).catch((error: unknown) => {
        if (!(error instanceof CliError) || error.code !== "invalid_credential_store") throw error;
        // Explicit deletion can replace a damaged record after validating its directory.
        return { secret: undefined };
      });
      if (file?.secret === null) return false;
      if (file) {
        await writeFileSecret(name, null);
        return true;
      }
      if (hasNoLinuxDesktopStore()) return false;
      return useStore(name, (entry, signal) => entry.deleteCredential(signal));
    },
  };
}

const keyEntry = secretEntry("developer-api-key");
export const isTemporaryAccessToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() === value &&
  /^nrs_cli_[A-Za-z0-9_-]{80,504}$/.test(value);

export function isKeySyntax(value: string): boolean {
  return (
    value.length <= 4096 &&
    value.trim() === value &&
    !/^(?:null|undefined)$/i.test(value) &&
    /^[A-Za-z0-9._~+/-]+=*$/.test(value)
  );
}

type KeyOrigin = "google_oauth" | "manual";

export const credentials = {
  async read(): Promise<{ key: string; storage: Storage; origin?: KeyOrigin } | null> {
    const { secret, storage } = await keyEntry.read();
    if (secret === null) return null;
    if (secret.startsWith("{")) {
      try {
        const record = JSON.parse(secret) as { version?: number; origin?: KeyOrigin; key?: string };
        if (
          record.version === 1 &&
          (record.origin === "google_oauth" || record.origin === "manual") &&
          typeof record.key === "string" &&
          isKeySyntax(record.key)
        )
          return { key: record.key, storage, origin: record.origin };
      } catch {
        throw storageError();
      }
      throw storageError();
    }
    if (secret.trim() === "" || /^(?:null|undefined)$/i.test(secret.trim())) return null;
    if (!isKeySyntax(secret)) throw storageError();
    return { key: secret, storage };
  },
  save(key: string, origin: KeyOrigin = "manual"): Promise<Storage> {
    return keyEntry.save(JSON.stringify({ version: 1, key, origin }));
  },
  remove: keyEntry.remove,
};

const authorizationEntry = secretEntry("google-authorization", true);
export const authorizationStorage = {
  async read(): Promise<Array<number> | null> {
    const { secret } = await authorizationEntry.read();
    return secret === null ? null : Array.from(Buffer.from(secret));
  },
  save: (value: Uint8Array) => authorizationEntry.save(Buffer.from(value).toString("utf8")),
  remove: authorizationEntry.remove,
};

export interface TemporaryAccess {
  accessToken: string;
  keyId: string;
  expiresAt: number;
}

const temporaryEntry = secretEntry("developer-api-access");
export const temporaryAccess = {
  async read(): Promise<TemporaryAccess | null> {
    const { secret } = await temporaryEntry.read();
    if (secret === null) return null;
    let data: Partial<TemporaryAccess> | null;
    try {
      data = JSON.parse(secret) as Partial<TemporaryAccess> | null;
    } catch {
      throw storageError();
    }
    if (
      !data ||
      !isTemporaryAccessToken(data.accessToken) ||
      typeof data.keyId !== "string" ||
      !/^[a-f0-9]{8}$/.test(data.keyId) ||
      typeof data.expiresAt !== "number" ||
      !Number.isFinite(data.expiresAt)
    ) {
      throw storageError();
    }
    if (data.expiresAt <= Date.now()) return null;
    return { accessToken: data.accessToken, keyId: data.keyId, expiresAt: data.expiresAt };
  },
  save: (access: TemporaryAccess) => temporaryEntry.save(JSON.stringify(access)),
  remove: temporaryEntry.remove,
};
