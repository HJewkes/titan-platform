import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSpool } from "@titan-design/owner-queue/spool";
import { INBOX_DEPOSIT, inboxCommands } from "./inbox.js";
import type { ConsoleContext } from "./owner-guard.js";

const LOOPBACK: ConsoleContext = { warnings: [], format: "json", surface: "http", auth: null, ownerWrites: false };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-by-rec-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** The command `titan-console inbox file` posts to: its args parse, then its run. */
async function file(byRec: unknown): Promise<void> {
  const command = inboxCommands({ dir })[INBOX_DEPOSIT];
  const args = command.args.parse({ depositId: "ask-1", asker: "seat-a", kind: "decide", door: "two-way", summary: "Which heading?", context: "", byRec });
  await command.run(args, LOOPBACK);
}

const filed = async (): Promise<unknown[]> => (await readSpool(dir)).items.map((item) => item.byRec);

describe("a by-recommendation declaration through inbox.deposit", () => {
  it("is carried on the filed item", async () => {
    const byRec = { topic: "wording", spend: false, guarded: false };

    await file(byRec);

    expect(await filed()).toEqual([byRec]);
  });

  it("is refused with a field left out, and files nothing", async () => {
    await expect(file({ topic: "wording", spend: false })).rejects.toThrow(/guarded/);

    expect(await filed()).toEqual([]);
  });
});
