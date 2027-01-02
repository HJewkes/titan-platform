import { describe, expect, it } from "vitest";
import { usePreCalibrationStatuses } from "./writing-statuses-fixtures.test-helpers.js";
import { L0_CHECKS } from "./eval-l0.js";
import { REGISTER_CHECK_IDS, endsOnShortest, registerCheck } from "./lint-register.js";
import { lint, tour, type BeatSpec } from "./voice-flow-fixtures.test-helpers.js";

// These tests pin the mechanics on fixtures; the shipped status table is data a recalibration changes (TP-4662).
usePreCalibrationStatuses();

// The tour's thesis_refs name h1, w4 and c1, so the first three beats carry those ids.
const THESIS_IDS = ["h1", "w4", "c1"];
const beats = (...spoken: string[]): BeatSpec[] => spoken.map((line, i) => [THESIS_IDS[i] ?? `b${i}`, "ch1", "WHAT", line]);
const rows = (...spoken: string[]) => lint(tour(beats(...spoken)), [registerCheck]);

// Ten words with no number, pronoun, contraction or device in them: a neutral base for the band tests.
const FILLER = "The queue moves each job to the next free worker.";
const filler = (n: number): string[] => Array.from({ length: n }, () => FILLER);

describe("Q-V11 register rows", () => {
  it("is registered in L0 and emits one warning row per metric", () => {
    const emitted = [...rows(...filler(16)).values()];

    expect(L0_CHECKS).toContain(registerCheck);
    expect(emitted.map((row) => row.check_id)).toEqual(REGISTER_CHECK_IDS);
    expect(emitted.every((row) => row.severity === "warning")).toBe(true);
  });

  it("keeps adjacent-delta out of the L0 register check, so the script stage never warns on it", () => {
    expect(REGISTER_CHECK_IDS).not.toContain("register:adjacent-delta");
  });

  const CROWDED = "It took 3 runs and 12 ms.";
  const perBeat = (crowded: number, total: number, line = CROWDED) =>
    rows(...Array.from({ length: total }, (_, i) => (i < crowded ? line : FILLER))).get("register:numbers-per-beat");

  it("passes one crowded beat in twenty, a 5% share under the cap", () => {
    expect(perBeat(1, 20)).toMatchObject({ severity: "warning", pass: true, value: 0.05, threshold: 0.24, detail_beats: ["h1"] });
  });

  it("warns on five crowded beats in twenty, a 25% share, naming the beats", () => {
    expect(perBeat(5, 20)).toMatchObject({ pass: false, value: 0.25, threshold: 0.24, detail_beats: ["h1", "w4", "c1", "b3", "b4"] });
  });

  it("passes a script with no crowded beat", () => {
    expect(perBeat(0, 20)).toMatchObject({ pass: true, value: 0, detail_beats: [] });
  });

  it("reports but never warns on a 100-word script whose every beat is crowded", () => {
    const hundred = "It took 3 runs and 12 ms on the free worker.";
    const short = rows(...Array.from({ length: 10 }, () => hundred)).get("register:numbers-per-beat");

    expect(short).toMatchObject({ pass: true, value: 1 });
    expect(short?.detail_beats).toHaveLength(10);
  });

  it("counts a run of number words in a beat as one mention", () => {
    expect(perBeat(5, 20, "It took two hundred and five runs.")).toMatchObject({ pass: true, value: 0 });
  });

  it("counts a beat whose number words are split by other words as crowded", () => {
    expect(perBeat(5, 20, "It took two runs and five retries.")).toMatchObject({ pass: false, value: 0.25 });
  });

  it("warns on a rate over the band's cap and passes one inside it", () => {
    const capped = rows(...filler(16), "It stops; it starts.").get("register:semicolons");
    const clean = rows(...filler(16)).get("register:semicolons");

    expect(capped).toMatchObject({ pass: false, threshold: 0.6 });
    expect(capped?.value).toBeCloseTo(6.098, 3);
    expect(clean).toMatchObject({ value: 0, pass: true });
  });

  it("warns on one over-represented phrase in a 157-word script and passes the same script without it", () => {
    const stock = rows(...filler(15), "The ledger matters most to the desk.").get("register:phrases");
    const plain = rows(...filler(15), "The ledger counts most to the desk.").get("register:phrases");

    expect(stock).toMatchObject({ severity: "warning", pass: false, threshold: 0.58 });
    expect(stock?.value).toBeCloseTo(6.369, 3);
    expect(plain).toMatchObject({ value: 0, pass: true });
  });

  it('warns on one "no X" negation in a 157-word script and passes the same script without it', () => {
    const negated = rows(...filler(15), "The desk prints with no ledger row.").get("register:neg-synthetic");
    const plain = rows(...filler(15), "The desk prints without a ledger row.").get("register:neg-synthetic");

    expect(negated).toMatchObject({ severity: "warning", pass: false, threshold: 2.5 });
    expect(negated?.value).toBeCloseTo(6.369, 3);
    expect(plain).toMatchObject({ value: 0, pass: true });
  });

  it("reports a downtoner rate over its band but never warns on it", () => {
    const row = rows(...filler(16), "It only waits here.").get("register:downtoners");

    expect(row).toMatchObject({ severity: "warning", pass: true, threshold: 3.6 });
    expect(row?.value).toBeCloseTo(6.098, 3);
  });

  it("reports the share of beats that end on their shortest sentence against chance, and never warns", () => {
    const button = "The desk reads each scan before it prints a label. It never guesses.";
    const steady = "It waits. The desk reads each scan before it prints a label.";

    const row = rows(button, button, steady, steady, "One sentence only.").get("register:shortest-last");

    expect(row).toMatchObject({ severity: "warning", pass: true, value: 0.5, threshold: 0.5, detail_beats: ["h1", "w4"] });
  });

  it("warns below a floor, passes inside the band, and warns over the cap", () => {
    const secondPerson = (n: number) => rows(...filler(16), ...Array.from({ length: n }, () => "You see it.")).get("register:second-person");

    expect(secondPerson(0)).toMatchObject({ value: 0, pass: false, threshold: 9.78 });
    expect(secondPerson(3)).toMatchObject({ pass: true, threshold: 29.44 });
    expect(secondPerson(3)?.value).toBeCloseTo(17.751, 3);
    expect(secondPerson(10)).toMatchObject({ pass: false, threshold: 29.44 });
  });

  it("reports but never warns on a script under 150 words", () => {
    const short = rows(...filler(14), "It stops; it starts.");

    expect(short.get("register:semicolons")?.value).toBeCloseTo(6.944, 3);
    expect([...short.values()].every((row) => row.pass)).toBe(true);
  });

  it("reads an unmeasurable metric as 0 and never warns on it", () => {
    const unpunctuated = Array.from({ length: 54 }, () => "word").join(" ");

    expect(rows(unpunctuated, unpunctuated, unpunctuated).get("register:sentence-cv")).toMatchObject({ value: 0, pass: true });
  });
});

describe("endsOnShortest", () => {
  it("is true only when the last of two or more sentences is shorter than every other", () => {
    expect(endsOnShortest("The desk reads each scan first. It prints.")).toBe(true);
    expect(endsOnShortest("It prints. The desk reads each scan first.")).toBe(false);
    expect(endsOnShortest("The desk prints. It waits now.")).toBe(false);
    expect(endsOnShortest("It prints.")).toBe(false);
  });
});
