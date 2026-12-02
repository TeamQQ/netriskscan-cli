import type { AsyncEntry } from "@napi-rs/keyring";

export class CredentialStoreUnavailable extends Error {
  constructor() {
    super(
      "The OS credential store is unavailable. Use a secret manager to supply NETRISKSCAN_API_KEY.",
    );
  }
}

async function useStore<T>(
  operation: (entry: AsyncEntry) => Promise<T>,
  name = "developer-api-key",
): Promise<T> {
  try {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    const entry = new AsyncEntry("netriskscan-cli", name, {
      linux: { store: "secret-service" },
    });
    return await operation(entry);
  } catch {
    throw new CredentialStoreUnavailable();
  }
}

export const credentials = {
  read: () => useStore((entry) => entry.getPassword()),
  save: (key: string) => useStore((entry) => entry.setPassword(key)),
  remove: () => useStore((entry) => entry.deleteCredential()),
};

export const authorizationStorage = {
  read: () => useStore((entry) => entry.getSecret(), "google-authorization"),
  save: (value: Uint8Array) => useStore((entry) => entry.setSecret(value), "google-authorization"),
  remove: () => useStore((entry) => entry.deleteCredential(), "google-authorization"),
};

export interface TemporaryAccess {
  accessToken: string;
  keyId: string;
  expiresAt: number;
}

const temporaryAccessEntry = "developer-api-access";
export const isTemporaryAccessToken = (value: unknown): value is string =>
  typeof value === "string" && /^nrs_cli_[A-Za-z0-9_-]{80,504}$/.test(value);

export const temporaryAccess = {
  async read(): Promise<TemporaryAccess | null> {
    const saved = await useStore((entry) => entry.getPassword(), temporaryAccessEntry);
    if (!saved) return null;
    try {
      const data = JSON.parse(saved) as Partial<TemporaryAccess> | null;
      if (data && isTemporaryAccessToken(data.accessToken) &&
          typeof data.keyId === "string" && /^[a-f0-9]{8}$/.test(data.keyId) &&
          typeof data.expiresAt === "number" && Number.isFinite(data.expiresAt) &&
          data.expiresAt > Date.now()) {
        return { accessToken: data.accessToken, keyId: data.keyId, expiresAt: data.expiresAt };
      }
    } catch {
      // Treat malformed stored credentials like expired credentials.
    }
    return null;
  },
  save: (access: TemporaryAccess) =>
    useStore((entry) => entry.setPassword(JSON.stringify(access)), temporaryAccessEntry),
  remove: () => useStore((entry) => entry.deleteCredential(), temporaryAccessEntry),
};
