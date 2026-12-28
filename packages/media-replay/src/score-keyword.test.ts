import { describe, expect, it } from "vitest";
import type { ReplayEvent } from "./schemas.js";
import { keywordScore } from "./score-keyword.js";

const HOUR_US = 3_600_000_000;

const wake = (clip_t_us: number, phrase?: string): ReplayEvent => ({ kind: "wake", clip_t_us, host_ns: String(clip_t_us), attrs: phrase === undefined ? { mode: "always" } : { phrase } });

const spoken = (t_us: number, phrase: string) => ({ t_us, kind: "keyword", attrs: { phrase } });

const options = { windowUs: 500_000, durationUs: HOUR_US };

describe("keywordScore", () => {
  it("counts a wake for the labelled phrase 100 ms later as a hit", () => {
    const score = keywordScore([spoken(1_000_000, "hey coach")], [wake(1_100_000, "hey coach")], options);

    expect(score).toEqual({ spoken: 1, hits: 1, falseAccepts: 0, otherPhraseWakes: 0, hours: 1, falseAcceptsPerHour: 0 });
  });

  it("counts a wake for a different phrase at the same time as a false accept", () => {
    const score = keywordScore([spoken(1_000_000, "hey coach")], [wake(1_100_000, "hey bench")], options);

    expect(score).toEqual({ spoken: 1, hits: 0, falseAccepts: 1, otherPhraseWakes: 0, hours: 1, falseAcceptsPerHour: 1 });
  });

  it("counts a wake outside the window as a false accept", () => {
    const score = keywordScore([spoken(1_000_000, "hey coach")], [wake(1_600_000, "hey coach")], options);

    expect(score).toMatchObject({ hits: 0, falseAccepts: 1 });
  });

  it("matches each labelled keyword once, so a repeated wake is a false accept", () => {
    const events = [wake(1_100_000, "hey coach"), wake(1_200_000, "hey coach")];

    const score = keywordScore([spoken(1_000_000, "hey coach")], events, options);

    expect(score).toMatchObject({ hits: 1, falseAccepts: 1 });
  });

  it("counts a wake naming no phrase inside a labelled keyword as a hit", () => {
    const score = keywordScore([spoken(1_000_000, "hey coach")], [wake(1_100_000)], options);

    expect(score).toMatchObject({ spoken: 1, hits: 1, falseAccepts: 0 });
  });

  it("still counts a wake naming no phrase outside every window as a false accept", () => {
    const score = keywordScore([spoken(1_000_000, "hey coach")], [wake(1_600_000)], options);

    expect(score).toMatchObject({ hits: 0, falseAccepts: 1 });
  });

  it("counts a wake inside a phrase the pipeline does not listen for apart, and leaves that phrase out of spoken", () => {
    const labels = [spoken(1_000_000, "hey claude"), spoken(5_000_000, "claude")];
    const events = [wake(1_200_000, "claude"), wake(5_100_000, "claude"), wake(9_000_000, "claude")];

    const score = keywordScore(labels, events, { ...options, listensFor: ["claude"] });

    expect(score).toMatchObject({ spoken: 1, hits: 1, otherPhraseWakes: 1, falseAccepts: 1 });
  });

  it("counts a keyword label naming no phrase as spoken when the pipeline listens for named phrases, and lets a wake hit it", () => {
    const unnamed = { t_us: 1_000_000, kind: "keyword" };

    const score = keywordScore([unnamed], [wake(1_100_000, "claude")], { ...options, listensFor: ["claude"] });

    expect(score).toMatchObject({ spoken: 1, hits: 1, falseAccepts: 0, otherPhraseWakes: 0 });
  });

  it("reports the hours behind a rate of zero", () => {
    const score = keywordScore([], [], { windowUs: 500_000, durationUs: HOUR_US / 2 });

    expect(score).toEqual({ spoken: 0, hits: 0, falseAccepts: 0, otherPhraseWakes: 0, hours: 0.5, falseAcceptsPerHour: 0 });
  });

  it("ignores label events of other kinds", () => {
    const score = keywordScore([{ t_us: 1_000_000, kind: "cough" }], [wake(1_000_000, "hey coach")], options);

    expect(score).toMatchObject({ spoken: 0, falseAccepts: 1 });
  });

  it("rejects a duration with nothing to rate over", () => {
    expect(() => keywordScore([], [], { windowUs: 500_000, durationUs: 0 })).toThrow(/durationUs/);
  });
});
