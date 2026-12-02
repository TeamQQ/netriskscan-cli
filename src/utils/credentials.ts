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
