import type { Clip } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { syntheticClip } from "../replay/fixtures.test-helpers.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { speakerReport } from "./speaker-report.js";
import { readRun } from "./table.js";
import { equalErrorRate, planTrials, speakerBench, speakerMarkdown, SpeakerRule, thresholdAt, type Embed } from "./speaker.js";

const clip = (set: string, speaker: string, n: number): Clip =>
  syntheticClip({ id: `${set}/${speaker}/${String(n).padStart(2, "0")}`, set, durationUs: 2_000_000, labels: { speaker } });

/** A unit vector at `degrees` from the x axis, so its cosine against [1, 0] is cos(degrees). */
const at = (degrees: number): Float32Array => Float32Array.from([Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]);

const row = (fields: Record<string, unknown>) =>
  SpeakerRule.parse({ rows: [{ id: "r", label: "test", model: "m.onnx", enrol: { sets: ["owner"], speakers: ["a"] }, impostors: { sets: ["other"] }, ...fields }] }).rows[0]!;

describe("bench speaker", () => {
  it("sets the threshold at 95% acceptance of held-out clips, never scoring the enrolment clips", async () => {
    // Enrolment clips sit on the enrolment direction (cosine 1); the 19 held-out clips spread from 0 to 54 degrees.
    const enrolClips = [1, 2, 3, 4, 5].map((n) => clip("owner", "a", n));
    const heldOut = Array.from({ length: 19 }, (_, i) => clip("owner", "a", 6 + i));
    const impostors = [clip("other", "b", 1), clip("other", "b", 2)];
    const angles = new Map<string, number>([...enrolClips.map((c) => [c.id, 0] as const), ...heldOut.map((c, i) => [c.id, i * 3] as const)]);
    angles.set(impostors[0]!.id, 80);
    angles.set(impostors[1]!.id, 52.5);
    const embed: Embed = (c) => Promise.resolve(at(angles.get(c.id)!));

    const summary = await speakerBench([...enrolClips, ...heldOut, ...impostors], row({}), embed);

    const result = summary.speakers[0]!;
    // 95% of 19 held-out clips needs all 19, so the threshold is the lowest held-out cosine (54 degrees), and the
    // impostor at 52.5 degrees gets through. Counting the 5 enrolment clips as well would raise it to 51 degrees.
    expect(result.threshold).toBeCloseTo(Math.cos((54 * Math.PI) / 180), 6);
    expect(result.targets).toBe(19);
    expect(result.acceptance).toBe(1);
    expect(summary.rejection).toBe(0.5);
  });

  it("enrols the first clips by id of the first speakers by label, and caps clips per speaker", () => {
    const clips = ["a", "b", "c"].flatMap((s) => Array.from({ length: 8 }, (_, i) => clip("owner", s, i)));

    const trials = planTrials(clips, row({ enrol: { sets: ["owner"], count: 2, utterances: 5 }, impostors: { sets: ["owner"] }, maxClipsPerSpeaker: 2 }));

    expect(trials.map((t) => t.speaker)).toEqual(["a", "b"]);
    expect(trials[0]!.enrol.map((c) => c.id)).toEqual(["owner/a/00", "owner/a/01", "owner/a/02", "owner/a/03", "owner/a/04"]);
    expect(trials[0]!.targets.map((c) => c.id)).toEqual(["owner/a/05", "owner/a/06"]);
    expect(trials[0]!.impostors.map((c) => c.id)).toEqual(["owner/b/00", "owner/b/01", "owner/c/00", "owner/c/01"]);
  });

  it("refuses a named speaker with no clip left to hold out", () => {
    const clips = [1, 2, 3, 4, 5].map((n) => clip("owner", "a", n));

    expect(() => planTrials(clips, row({}))).toThrow(/no held-out clip/);
  });

  it("puts the EER where false rejections and false accepts meet", () => {
    expect(equalErrorRate([0.9, 0.8, 0.7, 0.3], [0.1, 0.2, 0.75, 0.0])).toBe(0.25);
    expect(equalErrorRate([0.9, 0.8], [0.1, 0.2])).toBe(0);
  });

  it("keeps every target accepted when 5% of them is under one clip", () => {
    expect(thresholdAt([0.4, 0.9, 0.6], 0.95)).toBe(0.4);
  });

  it("reports a speaker with no impostor clip as not measured and keeps the pooled rejection defined", async () => {
    // Impostors come from speaker b only, so enrolled speaker b has nobody else to reject.
    const clips = ["a", "b"].flatMap((s) => Array.from({ length: 7 }, (_, i) => clip("owner", s, i)));
    const embed: Embed = (c) => Promise.resolve(at(c.labels.speaker === "a" ? 0 : 90));
    const both = row({ enrol: { sets: ["owner"], speakers: ["a", "b"], utterances: 5 }, impostors: { sets: ["impostor-b"] } });
    const impostorsOfA = Array.from({ length: 3 }, (_, i) => clip("impostor-b", "b", i));

    const summary = await speakerBench([...clips, ...impostorsOfA], both, embed);

    expect(summary.speakers.find((s) => s.speaker === "b")).toMatchObject({ impostors: 0, rejection: undefined, eer: undefined });
    expect(summary.rejection).toBe(1);
    expect(summary.meanEer).toBe(0);
    expect(speakerMarkdown([summary])).toContain("- r, speaker b: not measured (0 impostor clips)");
  });

  it("writes a report bench table reads, one row per speaker rule row named after it", async () => {
    const clips = Array.from({ length: 7 }, (_, i) => clip("owner", "a", i));
    // A human impostor makes the row human, as for the cross rows: generated only when every clip is generated.
    const human = syntheticClip({ id: "other/b/01", set: "other", durationUs: 2_000_000, labels: { speaker: "b" }, human: true });
    const summary = await speakerBench([...clips, human], row({}), (c) => Promise.resolve(at(c.labels.speaker === "a" ? 0 : 90)));
    const dir = mkdtempSync(join(tmpdir(), "speaker-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify(speakerReport([summary], { machine: "m", gitSha: "c".repeat(40), manifestSha256: "d".repeat(64) })));
    writeFileSync(join(dir, "clips.txt"), summary.clipIds.join("\n"));

    const [only] = readRun(dir).report.rows;

    expect(only).toMatchObject({ set: "r", origin: "human", clips: 8, speaker: { speakers: 1, unmeasured: [], impostorTrials: 1, rejection: 1 } });
  });

  it("leaves the pooled figures unmeasured when no enrolled speaker has an impostor clip", async () => {
    const clips = Array.from({ length: 7 }, (_, i) => clip("owner", "a", i));

    const summary = await speakerBench(clips, row({ impostors: { sets: ["owner"] } }), () => Promise.resolve(at(0)));

    expect(summary).toMatchObject({ rejection: undefined, meanEer: undefined, impostorTrials: 0 });
    expect(speakerMarkdown([summary])).not.toContain("NaN");
  });
});
