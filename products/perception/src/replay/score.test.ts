import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { syntheticClip } from "./fixtures.test-helpers.js";
import { poissonUpper95 } from "./score-keyword.js";
import { scoreSets } from "./score.js";

const HOUR_US = 3_600_000_000;
const event = (kind: ReplayEvent["kind"], t_us: number, attrs?: Record<string, unknown>): ReplayEvent => ({ kind, clip_t_us: t_us, host_ns: String(t_us * 1000), ...(attrs ? { attrs } : {}) });

/** A `vad` event every 100 ms, speaking from `fromUs` to `toUs`. */
function vadTrack(durationUs: number, fromUs: number, toUs: number): ReplayEvent[] {
  return Array.from({ length: durationUs / 100_000 }, (_, i) => event("vad", i * 100_000, { p: i * 100_000 >= fromUs && i * 100_000 < toUs ? 0.9 : 0.1 }));
}

describe("scoreSets pooling of the bench scores", () => {
  it("counts false onsets on a noise bed that has no turns label", () => {
    const bed = syntheticClip({ id: "noise/a", set: "noise", durationUs: 10_000_000, labels: { addressed: false, noise: { class: "fan", clipId: "noise/a" } } });

    const [row] = scoreSets([bed], new Map([[bed.id, vadTrack(10_000_000, 2_000_000, 4_000_000)]]), []);

    expect(row!.vad).toMatchObject({ falseOnsets: 1, speechRecall: undefined });
    expect(row!.vad!.falseOnsetsPerHour).toBeCloseTo(360, 0);
  });

  it("leaves a speech clip with no turns label out of the VAD score, so its speech is no false onset", () => {
    const read = syntheticClip({ id: "read/a", set: "read", durationUs: 10_000_000, labels: { transcript: "a sentence read aloud" } });

    const [row] = scoreSets([read], new Map([[read.id, vadTrack(10_000_000, 2_000_000, 8_000_000)]]), []);

    expect(row!.vad).toBeUndefined();
  });

  it("counts the hours of a clip with no wake once the run sets a keyword window", () => {
    const quiet = syntheticClip({ id: "talk/a", set: "talk", durationUs: HOUR_US, labels: { addressed: false } });
    const busy = syntheticClip({ id: "talk/b", set: "talk", durationUs: HOUR_US, labels: { addressed: false } });
    const byClip = new Map([[quiet.id, []], [busy.id, [event("wake", 5_000_000, { phrase: "hey coach" })]]]);

    const [row] = scoreSets([quiet, busy], byClip, [], { keywordWindowUs: 1_500_000 });

    expect(row!.keyword).toMatchObject({ falseAccepts: 1, hours: 2, falseAcceptsPerHour: 0.5 });
  });

  it("pools CPU, RSS and cold load from resource notes", () => {
    const clip = syntheticClip({ id: "turns/a", set: "turns", durationUs: 1_000_000, labels: {} });
    const notes = [event("note", 0, { load_ms: 120 }), event("note", 0, { cpu: 40, rss: 2 ** 20 }), event("note", 0, { cpu: 60, rss: 3 * 2 ** 20 })];

    const [row] = scoreSets([clip], new Map([[clip.id, notes]]), []);

    expect(row!.resources).toMatchObject({ rssPeakMb: 3, loadMs: 120, cpuPct: { n: 2, p50: 50 } });
  });

  it("adds none of the bench fields for a run that produced none of their events", () => {
    const clip = syntheticClip({ id: "turns/a", set: "turns", durationUs: 1_000_000, labels: { turns: [{ t0_us: 0, t1_us: 500_000, end: "complete" }] } });

    const [row] = scoreSets([clip], new Map([[clip.id, [event("endpoint", 600_000)]]]), []);

    expect(["transcript", "vad", "keyword", "resources"].filter((k) => k in row!)).toEqual([]);
  });
});

const eot = (n: number, endpoint: boolean) => syntheticClip({ id: `eot/${n}`, set: "eot", durationUs: 2_000_000, labels: { endpoint } });

const decision = (complete: boolean, t_us: number) => event("note", t_us, { model: "smart-turn", probability: complete ? 0.9 : 0.1, complete });
/** Tail silence closes every clip in the end, whatever the classifier said. */
const fallback = event("endpoint", 1_900_000, { reason: "fallback" });

describe("scoreSets end-of-turn classifier", () => {
  it("pools each clip's last classifier decision into accuracy with n and a 95% interval, ignoring fallback endpoints", () => {
    // 3 complete clips of which 2 called complete, 2 incomplete of which 1 called complete: 3 of 5 right.
    const clips = [eot(1, true), eot(2, true), eot(3, true), eot(4, false), eot(5, false)];
    const complete = new Set(["eot/1", "eot/2", "eot/4"]);
    const byClip = new Map(clips.map((c) => [c.id, [decision(!complete.has(c.id), 500_000), decision(complete.has(c.id), 1_000_000), fallback]]));

    const [row] = scoreSets(clips, byClip, [], { classifier: true });

    expect(row!.endpointClassifier).toMatchObject({ n: 5, correct: 3, accuracy: 0.6, precision: 2 / 3, recall: 2 / 3 });
    expect(row!.endpointClassifier).toMatchObject({ accuracyLow95: expect.closeTo(0.2307, 3), accuracyHigh95: expect.closeTo(0.8824, 3) });
    expect(row!.endOfTurnRecall).toBeUndefined();
  });

  it("gives a pipeline with no classifier no classifier figure, however many endpoints its timer emitted", () => {
    const clips = [eot(1, true), eot(2, false)];

    const [row] = scoreSets(clips, new Map(clips.map((c) => [c.id, [fallback]])), [], { endpointer: true, classifier: false });

    expect(row!.endpointClassifier).toEqual({ n: 2, notApplicable: true });
  });

  it("finds the classifier from its decisions when the log's pipeline is unknown", () => {
    const clips = [eot(1, true), eot(2, false)];
    const timerOnly = new Map(clips.map((c) => [c.id, [fallback]]));
    const decided = new Map(clips.map((c) => [c.id, [decision(c.labels.endpoint === true, 1_000_000), fallback]]));

    expect(scoreSets(clips, timerOnly, [])[0]!.endpointClassifier).toEqual({ n: 2, notApplicable: true });
    expect(scoreSets(clips, decided, [])[0]!.endpointClassifier).toMatchObject({ n: 2, correct: 2 });
  });
});

const keywordClip = (id: string, phrase?: string) =>
  syntheticClip({ id, set: "kw", durationUs: HOUR_US / 2, labels: { events: phrase ? [{ t_us: 1_000_000, kind: "keyword", attrs: { phrase } }] : [] } });

describe("scoreSets keyword recall per phrase", () => {
  const clips = [keywordClip("kw/1", "hey coach"), keywordClip("kw/2", "hey coach"), keywordClip("kw/3", "claude"), keywordClip("kw/4"), keywordClip("kw/5")];
  const byClip = new Map<string, ReplayEvent[]>([
    ["kw/1", [event("wake", 1_200_000, { phrase: "hey coach" })]],
    ["kw/2", []],
    ["kw/3", [event("wake", 1_100_000, { phrase: "claude" })]],
    ["kw/4", [event("wake", 9_000_000, { phrase: "coach" })]],
    ["kw/5", []],
  ]);

  it("reports recall for each of the row's phrases, a phrase never spoken as 0 of 0", () => {
    const [row] = scoreSets(clips, byClip, [], { keywordWindowUs: 2_000_000, phrases: ["hey coach", "coach", "hey claude", "claude"] });

    expect(row!.keyword!.phrases).toEqual([
      { phrase: "hey coach", spoken: 2, hits: 1 },
      { phrase: "coach", spoken: 0, hits: 0 },
      { phrase: "hey claude", spoken: 0, hits: 0 },
      { phrase: "claude", spoken: 1, hits: 1 },
    ]);
  });

  it("counts false accepts on the clips with no phrase, with their hours and the rule-of-three bound", () => {
    const [row] = scoreSets(clips, byClip, [], { keywordWindowUs: 2_000_000, phrases: ["claude"] });

    expect(row!.keyword!.phrases).toEqual([{ phrase: "claude", spoken: 1, hits: 1 }]);
    expect(row!.keyword!.noPhrase).toMatchObject({ clips: 2, falseAccepts: 1, hours: 1, perHour: 1 });
    expect(row!.keyword!.noPhrase!.perHourUpper95).toBeCloseTo(4.744, 2);
  });

  it("counts a wake inside a phrase the row does not listen for apart, and divides hits by the row's own phrases", () => {
    const own = [keywordClip("c/1", "claude"), keywordClip("c/2", "hey claude"), keywordClip("c/3", "hey coach"), keywordClip("c/4")];
    const claude = (t_us: number) => [event("wake", t_us, { phrase: "claude" })];
    const wakes = new Map<string, ReplayEvent[]>([["c/1", claude(1_100_000)], ["c/2", claude(1_300_000)], ["c/3", []], ["c/4", claude(1_000_000)]]);

    const [row] = scoreSets(own, wakes, [], { keywordWindowUs: 2_000_000, phrases: ["claude"] });

    expect(row!.keyword).toMatchObject({ spoken: 1, hits: 1, otherPhraseWakes: 1, falseAccepts: 1 });
    expect(row!.keyword!.noPhrase).toMatchObject({ clips: 1, falseAccepts: 1 });
  });

  it("scores wakes that name no phrase, as always-listening's do, against every labelled phrase", () => {
    const always = new Map<string, ReplayEvent[]>([
      ["kw/1", [event("wake", 1_200_000, { mode: "always" })]],
      ["kw/2", []],
      ["kw/3", [event("wake", 1_100_000, { mode: "always" })]],
      ["kw/4", [event("wake", 9_000_000, { mode: "always" })]],
      ["kw/5", []],
    ]);

    const [row] = scoreSets(clips, always, [], { keywordWindowUs: 2_000_000 });

    expect(row!.keyword).toMatchObject({ spoken: 3, hits: 2, falseAccepts: 1 });
    expect(row!.keyword!.phrases).toEqual([{ phrase: "claude", spoken: 1, hits: 1 }, { phrase: "hey coach", spoken: 2, hits: 1 }]);
  });

  it("bounds zero no-phrase false accepts above zero", () => {
    const quiet = new Map<string, ReplayEvent[]>([...byClip, ["kw/4", []]]);

    const [row] = scoreSets(clips, quiet, [], { keywordWindowUs: 2_000_000 });

    expect(row!.keyword!.noPhrase).toMatchObject({ falseAccepts: 0, perHour: 0 });
    expect(row!.keyword!.noPhrase!.perHourUpper95).toBeCloseTo(2.996, 2);
    expect(row!.keyword!.phrases.map((p) => p.phrase)).toEqual(["claude", "hey coach"]);
  });
});

describe("scoreSets end-of-turn recall", () => {
  const turns = { turns: [{ t0_us: 0, t1_us: 500_000, end: "complete" as const }] };

  it("leaves turns unscored for a run that never emitted an endpoint, so a keyword run shows no 0% recall", () => {
    const clip = syntheticClip({ id: "kw/a", set: "kw", durationUs: 1_000_000, labels: turns });

    const [row] = scoreSets([clip], new Map([[clip.id, [event("wake", 300_000, { phrase: "coach" })]]]), []);

    expect(row!.endOfTurnRecall).toBeUndefined();
  });

  it("scores 0% recall for an endpointer pipeline that emitted no endpoint at all", () => {
    const clip = syntheticClip({ id: "t/a", set: "t", durationUs: 1_000_000, labels: turns });

    const [row] = scoreSets([clip], new Map([[clip.id, []]]), [], { endpointer: true });

    expect(row!.endOfTurnRecall).toBe(0);
  });

  it("leaves turns unscored for a pipeline that is no endpointer, even if its log holds an endpoint", () => {
    const clip = syntheticClip({ id: "t/a", set: "t", durationUs: 1_000_000, labels: turns });

    const [row] = scoreSets([clip], new Map([[clip.id, [event("endpoint", 600_000)]]]), [], { endpointer: false });

    expect(row!.endOfTurnRecall).toBeUndefined();
  });

  it("scores a miss as 0% once the run emitted an endpoint anywhere", () => {
    const hit = syntheticClip({ id: "t/a", set: "t", durationUs: 1_000_000, labels: turns });
    const miss = syntheticClip({ id: "u/a", set: "u", durationUs: 1_000_000, labels: turns });

    const rows = scoreSets([hit, miss], new Map([[hit.id, [event("endpoint", 600_000)]], [miss.id, []]]), []);

    expect(rows.map((r) => [r.set, r.endOfTurnRecall])).toEqual([["t", 1], ["u", 0]]);
  });
});

describe("poissonUpper95", () => {
  it("bounds zero events at the rule of three and grows with the count", () => {
    expect(poissonUpper95(0)).toBeCloseTo(2.996, 2);
    expect(poissonUpper95(5)).toBeCloseTo(10.51, 1);
  });
});
