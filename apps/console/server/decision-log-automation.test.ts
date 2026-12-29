import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LedgerRowSchema } from "@titan-design/decider";
import { BY_REC_RESOLVER } from "@titan-design/owner-queue";
import { ANSWERS_FILE, createDecisionLog, type DecisionItem } from "./decision-log.js";

const ITEM: DecisionItem = {
  id: "q-ship",
  sources: [{ system: "deposit", ref: "fixture-asker/ship-1" }],
  kind: "approve",
  door: "two-way",
  summary: "Ship the lantern retry fix?",
  options: [
    { id: "ship", label: "Ship" },
    { id: "hold", label: "Hold" },
  ],
  keys: [],
  personal: false,
};

let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), "decision-log-automation-"));
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

describe("decision log", () => {
  it("ledgers an automation answer as the decider's and names the automation", async () => {
    const by = { ...BY_REC_RESOLVER, channel: "console-sweep" };
    const log = createDecisionLog({ stateDir, decisionsFile: null, humanOnly: async () => ({ known: true, initiatives: new Set() }) });

    await log.record(ITEM, { optionId: "ship", by, at: "2026-03-04T10:15:00.000Z" });

    const row: unknown = JSON.parse(await readFile(path.join(stateDir, ANSWERS_FILE), "utf8"));
    expect(LedgerRowSchema.parse(row)).toMatchObject({ answered_by: "decider", answer: "Ship" });
    expect(row).toMatchObject({ by });
  });
});
