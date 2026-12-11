import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TableRule } from "./rules.js";
import { benchTable, readRun } from "./table.js";

const RULE: TableRule = { rows: [{ id: "E1", measurement: "End-of-turn recall", pipeline: "energy-endpointer", sets: ["turns"] }] };

function row(origin: "generated" | "human", clips: number) {
  return { set: "turns", origin, clips, endOfTurnRecall: 0.5, earlyCloses: 1, pauses: 2, latencyMs: { n: 1, p10: 10, p50: 20, p90: 30, p95: 31 }, wakesPerHour: 0 };
}

function writeRun(root: string, name: string, rows: unknown[], ids: string[]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const report = { pipeline: "energy-endpointer", mode: "fast", machine: "linux-x64", gitSha: "a".repeat(40), manifestSha256: "b".repeat(64), hostRole: "server", rows };
  writeFileSync(join(dir, "report.json"), JSON.stringify(report));
  writeFileSync(join(dir, "clips.txt"), ids.map((id) => `${id}\n`).join(""));
  return dir;
}

const bodyRows = (markdown: string): string[] => markdown.split("\n").filter((l) => l.startsWith("| E1"));

describe("bench table", () => {
  it("gives a generated run and a human run over the same set two rows, each naming its own clips file", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const generated = writeRun(root, "gen", [row("generated", 3)], ["turns/g1", "turns/g2", "turns/g3"]);
    const human = writeRun(root, "human", [row("human", 2)], ["turns/h1", "turns/h2"]);

    const lines = bodyRows(benchTable([readRun(generated), readRun(human)], RULE, join(root, "results.md")));

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/\| generated \| 3 \|.*\| gen\/clips\.txt \| server \|/);
    expect(lines[1]).toMatch(/\| human \| 2 \|.*\| human\/clips\.txt \| server \|/);
  });

  it("keeps the two origins of one run on separate rows", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    const both = writeRun(root, "both", [row("generated", 3), row("human", 2)], ["turns/g1", "turns/h1"]);

    const lines = bodyRows(benchTable([readRun(both)], RULE, join(root, "results.md")));

    expect(lines.map((l) => l.split(" | ").slice(4, 6))).toEqual([["generated", "3"], ["human", "2"]]);
  });

  it("refuses a run directory with no clips.txt", () => {
    const root = mkdtempSync(join(tmpdir(), "table-"));
    mkdirSync(join(root, "old"));

    expect(() => readRun(join(root, "old"))).toThrow(/has no clips\.txt/);
  });
});
