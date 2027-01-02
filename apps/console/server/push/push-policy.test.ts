import { describe, expect, it } from "vitest";
import type { PushEntry } from "./log.js";
import { messageOf, planSweep, pushModeFrom, type PushItem, type PushKind } from "./policy.js";

const MINUTE = 60_000;

/** A local time in a synthetic week whose day 1 is 6 January 2031, so the expected hours hold in any time zone. */
const at = (day: number, clock: string): number => {
  const [hour, minute] = clock.split(":").map(Number);
  return new Date(2031, 0, 5 + day, hour, minute).getTime();
};

interface Scripted extends PushItem {
  closedAt: number;
}

const NEVER_CLOSED = at(30, "00:00");
const scripted = (id: string, kind: PushKind, openedAt: number, closedAt = NEVER_CLOSED): Scripted => ({ keys: [id], kind, openedAt, closedAt });

const stamp = (time: number): string => {
  const date = new Date(time);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getDate() - 5} ${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** One sweep a minute over the script, as the daemon runs it; each line is `<day> <time> <lane> <items>`. */
function replay(script: readonly Scripted[], from: number, to: number): string[] {
  const history: PushEntry[] = [];
  for (let now = from; now <= to; now += MINUTE) {
    const items = script.filter((item) => item.openedAt <= now && now < item.closedAt);
    history.push(...planSweep({ items, open: new Set(items.flatMap((item) => item.keys)), history, now }));
  }
  const itemsOf = (number: number): string => history.flatMap((entry) => (entry.type === "notice" && entry.number === number ? entry.items : [])).join("+");
  return history.map((entry) => `${stamp(entry.at)} ${entry.type === "notice" ? entry.lane : "answered"} ${itemsOf(entry.number)}`);
}

const planAt = (items: readonly PushItem[], now: number, history: readonly PushEntry[] = []): PushEntry[] => planSweep({ items, open: new Set(items.flatMap((item) => item.keys)), history, now });

describe("the push policy", () => {
  it("a synthetic week gives the expected send list", () => {
    const script = [
      scripted("quick", "prompt", at(1, "09:00"), at(1, "09:00") + 30_000),
      scripted("prompt-a", "prompt", at(1, "10:00"), at(1, "10:10")),
      scripted("question-a", "question", at(1, "10:02")),
      scripted("round-a", "round", at(1, "10:03")),
      scripted("merge-a", "merge", at(1, "10:30")),
      scripted("merge-b", "merge", at(1, "12:20")),
      scripted("night-prompt", "prompt", at(2, "23:00")),
      scripted("night-question", "question", at(2, "23:30")),
      scripted("deposit-a", "deposit", at(4, "06:30")),
      scripted("blocking-a", "blocking", at(5, "15:00"), at(5, "23:00")),
    ];

    expect(replay(script, at(1, "00:00"), at(7, "23:59"))).toEqual([
      "1 10:01 now prompt-a",
      "1 10:06 now question-a+round-a",
      "1 10:10 answered prompt-a",
      "1 12:00 gathered merge-a",
      "1 18:00 gathered merge-b",
      "3 07:00 gathered night-question",
      "4 07:00 gathered deposit-a",
      "5 15:01 now blocking-a",
      "6 07:00 answered blocking-a",
    ]);
  });

  it("past eight immediate notices in a day, the rest join the next gathered notice", () => {
    const script = Array.from({ length: 10 }, (_, index) => scripted(`q${index}`, "question", at(1, "08:00") + index * 10 * MINUTE));

    const sent = replay(script, at(1, "07:30"), at(1, "20:00"));

    expect(sent.filter((line) => line.includes(" now "))).toHaveLength(8);
    expect(sent.slice(8)).toEqual(["1 12:00 gathered q8+q9"]);
  });

  it("the daily count starts again the next day", () => {
    const script = [1, 2].flatMap((day) => Array.from({ length: 8 }, (_, index) => scripted(`d${day}-${index}`, "question", at(day, "08:00") + index * 10 * MINUTE)));

    expect(replay(script, at(1, "07:30"), at(2, "11:00")).filter((line) => line.includes(" now "))).toHaveLength(16);
  });

  it("a gathered notice missed at its hour is sent once when the console is back", () => {
    const script = [scripted("merge-a", "merge", at(1, "11:00")), scripted("merge-b", "merge", at(1, "12:10"))];

    expect(replay(script, at(1, "12:30"), at(1, "17:59"))).toEqual(["1 12:30 gathered merge-a"]);
  });

  it("a prompt's push expires 25 minutes after it opened, and an older prompt is not pushed", () => {
    const prompt: PushItem = { keys: ["prompt-a"], kind: "prompt", openedAt: at(1, "10:00") };

    expect(planAt([prompt], at(1, "10:24")).map((entry) => messageOf(entry).expiresAt)).toEqual([at(1, "10:25")]);
    expect(planAt([prompt], at(1, "10:25"))).toEqual([]);
  });

  it("a notice that holds more than prompts does not expire with them", () => {
    const items: PushItem[] = [{ keys: ["prompt-a"], kind: "prompt", openedAt: at(1, "10:00") }, { keys: ["question-a"], kind: "question", openedAt: at(1, "10:00") }];

    expect(planAt(items, at(1, "10:05")).map((entry) => messageOf(entry).expiresAt)).toEqual([null]);
  });

  it("a prompt that joins a notified row gets its own notice, expiring by its own open time", () => {
    const row = (...prompts: [id: string, openedAt: number][]): PushItem => {
      const asks = prompts.map(([id, openedAt]): PushItem => ({ keys: [id], kind: "prompt", openedAt }));
      return { keys: asks.flatMap((each) => each.keys), kind: "prompt", openedAt: asks[0]!.openedAt, asks };
    };
    const [first] = planAt([row(["prompt-a", at(1, "10:00")])], at(1, "10:05"));

    const next = planAt([row(["prompt-a", at(1, "10:00")], ["prompt-b", at(1, "10:30")])], at(1, "10:32"), [first!]);

    expect(next.map((entry) => entry.type === "notice" && [entry.items, entry.expiresAt, entry.waiting])).toEqual([[[["prompt-b"]], at(1, "10:55"), 1]]);
  });

  it("an answered notice is replaced under its own number, without sound", () => {
    const now = at(1, "10:05");
    const [notice] = planAt([{ keys: ["question-a"], kind: "question", openedAt: at(1, "10:00") }], now);

    const replaced = planAt([], now + MINUTE, [notice!]);

    expect(replaced.map(messageOf)).toEqual([{ number: notice!.number, sentence: "Already answered", waiting: 0, sound: false, expiresAt: null }]);
    expect(planAt([], now + 2 * MINUTE, [notice!, ...replaced])).toEqual([]);
  });
});

describe("TITAN_CONSOLE_PUSH", () => {
  it("is off unless set, and takes shadow or on", () => {
    expect([undefined, "", "off", "shadow", "on"].map(pushModeFrom)).toEqual(["off", "off", "off", "shadow", "on"]);
  });

  it("refuses any other value", () => {
    expect(() => pushModeFrom("1")).toThrow('TITAN_CONSOLE_PUSH must be off, shadow or on, got "1"');
  });
});
