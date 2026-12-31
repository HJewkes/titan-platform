import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@titan-design/rpc-protocol/narrow";
import { dataDir } from "../on-mac.js";
import { writeWhole } from "../save-files.js";
import type { SessionsHost } from "../snapshot.js";

const urlFile = (host: SessionsHost): string => join(dataDir(host), "panel.url");

/** Replaces the file of a panel started earlier. Returns its path, which is safe to print; the URL is not. */
export function writeUrlFile(host: SessionsHost, url: string): string {
  const file = urlFile(host);
  mkdirSync(dataDir(host), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeWhole(temporary, `${url}\n`);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return file;
}

/** Leaves the file of a panel started later alone. */
export function removeUrlFile(host: SessionsHost, url: string): void {
  const file = urlFile(host);
  try {
    if (readFileSync(file, "utf8").trim() === url) rmSync(file, { force: true });
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}
