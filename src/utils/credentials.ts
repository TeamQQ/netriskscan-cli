import type { AsyncEntry } from "@napi-rs/keyring";

export class CredentialStoreUnavailable extends Error {
  constructor() {
    super(
      "The OS credential store is unavailable. Use a secret manager to supply NETRISKSCAN_API_KEY.",
    );
  }
}

async function useStore<T>(operation: (entry: AsyncEntry) => Promise<T>): Promise<T> {
  try {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    const entry = new AsyncEntry("netriskscan-cli", "developer-api-key", {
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
