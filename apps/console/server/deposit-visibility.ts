/**
 * Since when each deposit has been in the owner's queue without a break, kept in `<stateDir>/auto-by-rec/visible.json`.
 * A deposit's file time cannot say this: a deposit can be withdrawn and restored, superseded, or stand behind another row,
 * and none of that time was put to the owner. So the clock starts at the first pass that sees the deposit, or at a later
 * restore, and a deposit missing from a pass loses its place.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { OwnerItem } from "@titan-design/owner-queue";

const VISIBLE_FILE = path.join("auto-by-rec", "visible.json");
const recordSchema = z.record(z.string(), z.iso.datetime({ offset: true }));

/** An absent or unreadable record is empty, which only starts every wait again. */
async function readRecord(file: string): Promise<Map<string, string>> {
  try {
    return new Map(Object.entries(recordSchema.parse(JSON.parse(await readFile(file, "utf8")))));
  } catch {
    return new Map();
  }
}

async function writeRecord(file: string, record: ReadonlyMap<string, string>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(Object.fromEntries(record)), { mode: 0o600 });
  await rename(temp, file);
}

const later = (a: string, b: string | undefined): string => (b !== undefined && Date.parse(b) > Date.parse(a) ? b : a);

export async function visibleSince(stateDir: string, shown: readonly OwnerItem[], restores: ReadonlyMap<string, string>, at: Date): Promise<ReadonlyMap<string, string>> {
  const file = path.join(stateDir, VISIBLE_FILE);
  const before = await readRecord(file);
  const record = new Map(shown.map(({ id }) => [id, later(before.get(id) ?? at.toISOString(), restores.get(id))]));
  await writeRecord(file, record);
  return record;
}
