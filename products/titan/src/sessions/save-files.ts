import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionLayoutSchema, type SessionLayout } from "@titan-design/session-layout";
import { errorCode } from "@titan-design/rpc-protocol/narrow";
import { SessionsRefused } from "./find-session.js";
import { dataDir } from "./on-mac.js";
import type { SessionsHost } from "./snapshot.js";

const EXTENSION = ".json";
const savesDir = (host: SessionsHost): string => join(dataDir(host), "saves");

/** Checked before the name becomes a path. */
export function checkSaveName(name: string): string {
  const parsed = sessionLayoutSchema.shape.name.safeParse(name);
  if (!parsed.success) throw new SessionsRefused(`"${name}" is not a usable save name: it ${parsed.error.issues[0]?.message ?? "is invalid"}`);
  return parsed.data;
}

/** Creates an owner-only file; one that exists is an error. */
export function writeWhole(file: string, text: string): void {
  const handle = openSync(file, "wx", 0o600);
  try {
    writeFileSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

/** Appears whole or not at all. A hard link refuses an existing name in one step, which a rename would replace. */
export function writeSave(host: SessionsHost, save: SessionLayout, { force }: { force: boolean }): void {
  const dir = savesDir(host);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `${save.name}${EXTENSION}`);
  const temporary = join(dir, `.${randomUUID()}.tmp`);
  try {
    writeWhole(temporary, `${JSON.stringify(save, null, 2)}\n`);
    if (force) renameSync(temporary, target);
    else linkSync(temporary, target);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    throw new SessionsRefused(`a save named "${save.name}" already exists; --force replaces it`);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export const dropSave = (host: SessionsHost, name: string): void => rmSync(join(savesDir(host), `${name}${EXTENSION}`), { force: true });

function parseSave(text: string): SessionLayout {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SessionsRefused("it is not valid JSON");
  }
  const parsed = sessionLayoutSchema.safeParse(data);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new SessionsRefused([issue?.path.join("."), issue?.message].filter(Boolean).join(": "));
}

export function readSave(host: SessionsHost, wanted: string): SessionLayout {
  const name = checkSaveName(wanted);
  let text: string;
  try {
    text = readFileSync(join(savesDir(host), `${name}${EXTENSION}`), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new SessionsRefused(`no save is named "${name}"`);
    throw error;
  }
  try {
    return parseSave(text);
  } catch (error) {
    if (error instanceof SessionsRefused) throw new SessionsRefused(`the save "${name}" cannot be used: ${error.message}`);
    throw error;
  }
}

/** `save` is null when the file cannot be used, so one bad file does not hide the rest. */
interface ListedSave {
  name: string;
  save: SessionLayout | null;
}

function readOrNull(host: SessionsHost, name: string): SessionLayout | null {
  try {
    return readSave(host, name);
  } catch {
    return null;
  }
}

/** Newest first, with unusable files last. */
export function listSaves(host: SessionsHost): ListedSave[] {
  let files: string[];
  try {
    files = readdirSync(savesDir(host));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const names = files.filter((file) => file.endsWith(EXTENSION) && !file.startsWith(".")).map((file) => file.slice(0, -EXTENSION.length));
  const savedAt = ({ save }: ListedSave): number => (save === null ? -Infinity : Date.parse(save.savedAt));
  const saves = names.map((name) => ({ name, save: readOrNull(host, name) }));
  return saves.sort((a, b) => (savedAt(a) === savedAt(b) ? a.name.localeCompare(b.name) : savedAt(b) - savedAt(a)));
}
