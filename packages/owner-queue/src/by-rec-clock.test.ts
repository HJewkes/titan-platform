import { describe, expect, it } from "vitest";
import { observeSilence, type SilenceRecord } from "./by-rec-clock.js";

const HOUR_MS = 3_600_000;
const START = Date.parse("2031-03-05T00:00:00.000Z");
const hour = (hours: number): string => new Date(START + hours * HOUR_MS).toISOString();

interface PassOverrides {
  shown?: string[];
  restores?: ReadonlyMap<string, string>;
  intervalMs?: number;
}

function passAt(record: unknown, hours: number, { shown = ["q"], restores = new Map(), intervalMs = HOUR_MS }: PassOverrides = {}): SilenceRecord {
  return observeSilence(record, { at: new Date(hour(hours)), shown, restores, intervalMs });
}

/** Complete hourly passes from hour `from` to hour `to`, both included. */
function hourly(from: number, to: number, record?: SilenceRecord): SilenceRecord {
  let current = passAt(record, from);
  for (let at = from + 1; at <= to; at += 1) current = passAt(current, at);
  return current;
}

describe("observeSilence", () => {
  it("hourly passes for 24 h complete the wait", () => {
    expect(hourly(0, 24)).toEqual({ lastPass: hour(24), since: { q: hour(0) } });
  });

  it.each([
    ["a 30 h outage", 5, 35],
    ["a day of gapped passes, which never reach the clock", 10, 34],
    ["a spell in mode off, which never reaches the clock", 20, 23],
  ])("%s restarts the wait", (_name, lastPass, next) => {
    expect(passAt(hourly(0, lastPass), next).since).toEqual({ q: hour(next) });
  });

  it("keeps the wait at exactly two intervals and restarts it just past them", () => {
    const record = hourly(0, 5);

    expect(passAt(record, 7).since).toEqual({ q: hour(0) });
    expect(passAt(record, 7 + 1 / HOUR_MS).since).toEqual({ q: hour(7 + 1 / HOUR_MS) });
  });

  it("a last pass in the future restarts the wait", () => {
    expect(passAt(hourly(0, 5), 4).since).toEqual({ q: hour(4) });
  });

  it("a restore between passes restarts it once", () => {
    const restores = new Map([["q", hour(5.5)]]);

    const restarted = passAt(hourly(0, 5), 6, { restores });

    expect(restarted.since).toEqual({ q: hour(6) });
    expect(passAt(restarted, 7, { restores }).since).toEqual({ q: hour(6) });
  });

  it("a restore the previous pass had not read yet still restarts the wait", () => {
    expect(passAt(hourly(0, 5), 6, { restores: new Map([["q", hour(4.5)]]) }).since).toEqual({ q: hour(6) });
  });

  it("a restore time that cannot be read restarts the wait", () => {
    expect(passAt(hourly(0, 5), 6, { restores: new Map([["q", "yesterday"]]) }).since).toEqual({ q: hour(6) });
  });

  it("a question missing from one complete pass starts again, and the others keep their wait", () => {
    const both = passAt(undefined, 0, { shown: ["q", "r"] });
    const without = passAt(both, 1, { shown: ["r"] });

    expect(passAt(without, 2, { shown: ["q", "r"] }).since).toEqual({ q: hour(2), r: hour(0) });
  });

  it.each([
    ["absent", undefined],
    ["null", null],
    ["raw text", JSON.stringify({ lastPass: hour(5), since: { q: hour(0) } })],
    ["without a last pass", { since: { q: hour(0) } }],
    ["with a last pass that is no instant", { lastPass: "0", since: { q: hour(0) } }],
    ["with one start that is no instant", { lastPass: hour(5), since: { q: hour(0), r: "0" } }],
    ["with an unknown field", { lastPass: hour(5), since: { q: hour(0) }, mode: "shadow" }],
    ["with a start after its last pass", { lastPass: hour(5), since: { q: hour(5.5) } }],
  ])("an unreadable record restarts it: %s", (_name, record) => {
    expect(passAt(record, 6).since).toEqual({ q: hour(6) });
  });

  it("does not take an inherited property for a start time", () => {
    expect(passAt(hourly(0, 5), 6, { shown: ["constructor"] }).since).toEqual({ constructor: hour(6) });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses an interval of %s, which could not bound a gap", (intervalMs) => {
    expect(() => passAt(undefined, 0, { intervalMs })).toThrow(RangeError);
  });
});
