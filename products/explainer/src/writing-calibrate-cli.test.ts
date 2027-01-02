import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calibrateWriting, formatWritingCheck, parseWritingCheck, WRITING_CHECK_FILE, type WritingCheck } from "@titan-design/prose";
import { describe, expect, it } from "vitest";
import { runEvalCli } from "./eval-cli.js";
import { loadCorpus, readPrecision, readThresholds } from "./writing-calibrate-cli.js";

const fixture = (name: string): string => fileURLToPath(new URL(`../fixtures/writing-calibrate/${name}`, import.meta.url));

function twinCheck(): WritingCheck {
  const { docs, manifestSha256 } = loadCorpus(fixture("corpus-manifest.tsv"));
  return calibrateWriting({ docs, thresholds: readThresholds(WRITING_CHECK_FILE), precision: readPrecision(fixture("precision.json")), manifestSha256, sourceSha: "synthetic" });
}

describe("eval writing-calibrate on the synthetic twin", () => {
  it("parity: the synthetic twin gives the metrics the research tool pinned", () => {
    const golden = parseWritingCheck(readFileSync(fixture("golden.json"), "utf8"));
    const check = parseWritingCheck(formatWritingCheck(twinCheck()));

    expect(check.rows).toEqual(golden.rows);
    expect(check.status).toEqual(golden.status);
    expect(check.statusByBucket).toEqual(golden.statusByBucket);
    expect(check.statusDetail).toEqual(golden.statusDetail);
    expect(check.refit5foldByChannel).toEqual(golden.refit5foldByChannel);
    expect(check.band10pct).toEqual(golden.band10pct);
  });

  it("writes numbers only: no text, id or cluster key reaches the output", () => {
    const output = formatWritingCheck(twinCheck());

    for (const leak of ["held-a", "ch:alpha", "input:one", "texts/", "queue"]) expect(output).not.toContain(leak);
  });

  it("the command writes the derived JSON and exits 0", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "writing-calibrate-")), "check.json");

    const code = await runEvalCli(["eval", "writing-calibrate", fixture("corpus-manifest.tsv"), "--precision", fixture("precision.json"), "--source-sha", "synthetic", "--out", out]);

    expect(code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(formatWritingCheck(twinCheck()));
  });

  it("a manifest with the wrong header is a usage error", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "writing-calibrate-")), "check.json");

    const code = await runEvalCli(["eval", "writing-calibrate", fixture("precision.json"), "--precision", fixture("precision.json"), "--source-sha", "synthetic", "--out", out]);

    expect(code).toBe(2);
  });
});
