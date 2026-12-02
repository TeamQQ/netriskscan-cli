import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const service = `netriskscan-cli-test-${randomUUID()}`;
const script = `
import assert from "node:assert/strict";
import { AsyncEntry } from "@napi-rs/keyring";

const [service, operation] = process.argv.slice(1);
const entry = new AsyncEntry(service, "developer-api-key", { linux: { store: "secret-service" } });
const value = "test-credential-not-an-api-key";

if (operation === "save") {
  assert.equal(await entry.getPassword(), null);
  await entry.setPassword(value);
} else if (operation === "read") {
  // The key must survive the original process.
  assert.equal(await entry.getPassword(), value);
} else if (operation === "empty") {
  assert.equal(await entry.getPassword(), null);
} else {
  if (await entry.deleteCredential()) assert.equal(await entry.getPassword(), null);
}
`;

function run(operation) {
  execFileSync(process.execPath, ["--input-type=module", "-e", script, service, operation], {
    stdio: "inherit",
    timeout: 20_000,
  });
}

try {
  run("save");
  run("read");
  run("remove");
  run("empty");
} finally {
  run("remove");
}

console.log(`Native credential store passed (${process.platform}, Node ${process.version})`);
