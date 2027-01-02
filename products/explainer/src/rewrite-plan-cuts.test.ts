import { describe, expect, it } from "vitest";
import { runL0, type L0Result } from "./eval-l0.js";
import { FILLER, NAMING, tourOf } from "./hallmark-fixtures.test-helpers.js";
import { hallmarkCheck } from "./lint-hallmarks.js";
import { rewriteScript } from "./rewrite-pass.js";
import { planRegisterEdits, type BeatDirective, type RewriteRound } from "./rewrite-plan.js";
import { fakeRewriter } from "./rewrite-fixtures.test-helpers.js";
import { spokenText } from "@titan-design/prose";
import { sonnet } from "./judge-fakes.test-helpers.js";
import type { BeatSpec } from "./voice-flow-fixtures.test-helpers.js";

const specsOf = (lines: readonly string[]): BeatSpec[] => lines.map((spoken, i) => [`b${i + 1}`, `ch${1 + (i % 4)}`, "WHAT", spoken]);
const cutsFor = (lines: readonly string[], beat: string): string[] | undefined => {
  const script = tourOf(specsOf(lines));
  const plan = planRegisterEdits(script, runL0(script, undefined, [hallmarkCheck]));
  return plan.directives.find((directive) => directive.beat === beat)?.cuts;
};

describe("planRegisterEdits: hallmark cuts", () => {
  it("lists the naming sentences of a beat while the naming-refrain row fails", () => {
    expect(cutsFor([...FILLER, ...NAMING], "b11")).toEqual([NAMING[0]]);
    expect(cutsFor([...FILLER, ...NAMING], "b13")).toEqual([NAMING[2]]);
  });

  it("gives no cuts once the naming-refrain row passes", () => {
    expect(cutsFor([...FILLER, NAMING[0]!], "b11")).toBeUndefined();
  });

  it("still lists a teaser sentence that carries a cue word", () => {
    const teaser = "By the end of this, you'll be able to fix any kettle.";
    const lines = [...FILLER, teaser];
    const script = tourOf(specsOf(lines).map((spec, i): BeatSpec => (i === 10 ? [spec[0], spec[1], spec[2], spec[3], { visual: { assertion: "A kettle", job: "numbers", cues: [{ action: "V6", target: "kettle-card", atCue: "kettle" }] } }] : spec)));
    const plan = planRegisterEdits(script, runL0(script, undefined, [hallmarkCheck]));

    expect(plan.directives.find((directive) => directive.beat === "b11")?.cuts).toEqual([teaser]);
  });
});

const LONG = [
  "A gardener who waits through the whole spring will notice the first green tips near the wall.",
  "The same gardener keeps a small notebook and writes down what came up after each warm week.",
];
const shortMean: L0Result = { check_id: "register:sentence-mean", mode: "heuristic", severity: "warning", value: 8, threshold: 12.51, pass: false, detail_beats: [] };

// Fourteen words: over the mean floor alone, under it once a nine-word cut sentence is counted beside it.
const MIDDLING = "A gardener who waits all spring will notice the first green tips appear.";

const directiveFor = (b11: string, round: RewriteRound = 1): BeatDirective | undefined => {
  const script = tourOf(specsOf([...FILLER, b11, ...NAMING.slice(1)]));
  const rows = [...runL0(script, undefined, [hallmarkCheck]), shortMean];
  return planRegisterEdits(script, rows, { round }).directives.find((directive) => directive.beat === "b11");
};
const total = (lengths: readonly number[] = []): number => lengths.reduce((sum, n) => sum + n, 0);

describe("planRegisterEdits: shape beside cuts", () => {
  it("plans sentence lengths for only the words the cuts leave", () => {
    const directive = directiveFor([NAMING[0], ...LONG].join(" "));

    expect(directive?.cuts).toEqual([NAMING[0]]);
    expect(total(directive?.shape)).toBe(spokenText(LONG).words.length);
  });

  it("gives no shape to a beat whose every sentence is cut", () => {
    const directive = directiveFor(NAMING.join(" "));

    expect(directive?.cuts).toEqual(NAMING);
    expect(directive?.shape).toBeUndefined();
  });

  it("does not reshape in round 2 a beat long enough without its cut", () => {
    const directive = directiveFor(`${NAMING[0]} ${MIDDLING}`, 2);

    expect(directive?.cuts).toEqual([NAMING[0]]);
    expect(directive?.shape).toBeUndefined();
  });
});

describe("rewriteScript: a deleted cut sentence", () => {
  it("is not refused as too short", async () => {
    // A spoken id makes the pass run a round whatever the register rows say.
    const script = tourOf(specsOf([...FILLER, `${NAMING.join(" ")} ${LONG[0]}`, "The gardener logged the work as TP-1010 before the light went."]));
    const { harness } = fakeRewriter((id) => (id === "b11" ? { id, spoken: LONG[0]!, labels_added: [] } : undefined));

    const { report } = await rewriteScript(script, { harness, judge: sonnet, rounds: 1 });

    const refused = report.rounds[0]?.rejected.find((beat) => beat.beat === "b11")?.rejections.map((r) => r.rule) ?? [];
    expect(report.calls.length).toBeGreaterThan(0);
    expect(refused).not.toContain("length");
  });
});
