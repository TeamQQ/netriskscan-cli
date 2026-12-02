import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const CLI_ID = /^[a-f0-9]{32}$/;

export async function getInstallationId(): Promise<string> {
  const directory = join(homedir(), ".netriskscan");
  const path = join(directory, "installation-id");
  try {
    return await readId(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const id = randomUUID().replaceAll("-", "");
  const temporaryPath = join(directory, `installation-${id}.tmp`);
  await writeFile(temporaryPath, id, { flag: "wx", mode: 0o600 });
  try {
    // Publish the whole identifier atomically, retaining the winner of a concurrent first run.
    await link(temporaryPath, path);
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return await readId(path);
  } finally {
    await unlink(temporaryPath);
  }
}

async function readId(path: string): Promise<string> {
  const id = (await readFile(path, "utf8")).trim();
  if (!CLI_ID.test(id)) throw new Error("The NetRiskScan installation ID could not be read.");
  return id;
}
