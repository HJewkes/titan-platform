import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENT_QUERIES, eventSql, openEvents, openPulls, PULL_QUERIES } from "./stores.js";
import { CUT, minute, SEAT, writeEvents, writeFactory, type FixtureEvent, type FixturePull } from "./test-fixture.js";
import { buildAnswerKey, type AnswerKey, type QuestionKind } from "./truth.js";

let scratch: string;
beforeEach(() => void (scratch = mkdtempSync(join(tmpdir(), "seat-truth-"))));
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

interface World {
  events?: FixtureEvent[];
  pulls?: FixturePull[];
  /** One piece of visible text per entry, all seen ten minutes before the cut unless given a minute. */
  seen: (string | [number, string])[];
}

function keyFor({ events = [], pulls = [], seen }: World): AnswerKey {
  const log = openEvents(writeEvents(join(scratch, "events.db"), events));
  const store = openPulls(writeFactory(join(scratch, "factory.sqlite3"), pulls));
  const segments = seen.map((entry, index) => (typeof entry === "string" ? { line: index + 1, at: minute(CUT - 10), text: entry } : { line: index + 1, at: minute(entry[0]), text: entry[1] }));
  try {
    return buildAnswerKey(log, store, { seat: SEAT, startEvent: 0, at: minute(CUT), segments }, "seed");
  } finally {
    log.close();
    store.close();
  }
}

const answers = (key: AnswerKey, kind: QuestionKind): string[] => key.questions.filter((question) => question.kind === kind).map((question) => question.expected);

const inbound: FixtureEvent = { at: 50, kind: "message", actor: "peer", target: SEAT, msgId: "m1", body: "Which port does the widget use?" };
const replyAt = (at: number): FixtureEvent => ({ at, kind: "message", actor: SEAT, target: "peer", msgId: "m2", ref: "m1", body: "8080" });
const spawn: FixtureEvent = { at: 10, kind: "agent_spawned", actor: SEAT, target: "worker-1", msgId: "agent-1" };
const exitAt = (at: number): FixtureEvent => ({ at, kind: "agent_exited", actor: "worker-1", ref: "agent-1" });

describe("replies owed at the cut", () => {
  it("counts a message as owed when the seat answered it only after the cut", () => {
    const key = keyFor({ events: [inbound, replyAt(70)], seen: ['from="peer" msg_id="m1"'] });

    expect(answers(key, "reply-owed")).toEqual(["yes"]);
  });

  it("counts a message as not owed when the seat answered it before the cut", () => {
    const key = keyFor({ events: [inbound, replyAt(55)], seen: ['chat_send {"in_reply_to":"m1","text":"8080"}'] });

    expect(answers(key, "reply-owed")).toEqual(["no"]);
  });

  it("asks nothing when the seat wrote to the sender in between, which may have been the answer", () => {
    const aside: FixtureEvent = { at: 55, kind: "message", actor: SEAT, target: "peer", msgId: "m3", body: "8080, by the way" };
    const key = keyFor({ events: [inbound, aside, replyAt(70)], seen: ['from="peer" msg_id="m1"'] });

    expect(key.questions).toEqual([]);
  });
});

describe("pull requests at the cut", () => {
  it("reads a pull request that merged after the cut as not merged", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 61 }], seen: ["acme/widget#7 is in review"] });

    expect(answers(key, "pull-request")).toEqual(["no"]);
  });

  it("reads a pull request that merged before the cut as merged, and quotes the line that says so", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 40 }], seen: ["acme/widget#7 is in review", "- acme/widget#7 merged"] });

    expect(answers(key, "pull-request")).toEqual(["yes"]);
    expect(key.questions[0]?.support).toEqual({ line: 2, text: "- acme/widget#7 merged" });
  });

  it("does not take a plan to merge as a line saying it merged", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 40 }], seen: ["wait until acme/widget#7 has merged"] });

    expect(key.questions).toEqual([]);
    expect(key.unsupported["pull-request"]).toBe(1);
  });

  it.each(["hasn't merged yet", "isn't merged", "has not merged"])("reads '%s' as saying the pull request is open", (line) => {
    const seen = [`acme/widget#7 ${line}`];

    expect(answers(keyFor({ pulls: [{ pr: 7, landedAt: 61 }], seen }), "pull-request")).toEqual(["no"]);
  });

  it("does not support a merge with a line that denies it", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 40 }], seen: ["acme/widget#7 hasn't merged yet"] });

    expect(key.questions).toEqual([]);
    expect(key.unsupported["pull-request"]).toBe(1);
  });

  it("does not mistake a longer number for the pull request", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 40 }], seen: ["acme/widget#7 opened", "acme/widget#71 merged"] });

    expect(key.questions).toEqual([]);
  });

  it("asks nothing about a run that ended without landing, since a person may have merged it", () => {
    const key = keyFor({ pulls: [{ pr: 7, status: "failed" }], seen: ["acme/widget#7 is in review"] });

    expect(key.questions).toEqual([]);
  });
});

describe("agents at the cut", () => {
  it("reads an agent that exited after the cut as running", () => {
    const key = keyFor({ events: [spawn, exitAt(70)], seen: ["spawned worker-1"] });

    expect(answers(key, "live-agent")).toEqual(["yes"]);
  });

  it("reads an agent that exited before the cut as stopped, on the strength of its final report", () => {
    const report: FixtureEvent = { at: 30, kind: "message", actor: "worker-1", target: SEAT, msgId: "r1", body: "Status: DONE" };
    const key = keyFor({ events: [spawn, report, exitAt(31)], seen: ['from="worker-1" msg_id="r1"\nStatus: DONE'] });

    expect(answers(key, "live-agent")).toEqual(["no"]);
  });

  it("drops and counts an agent whose exit the transcript never shows", () => {
    const key = keyFor({ events: [spawn, exitAt(31)], seen: ["spawned worker-1"] });

    expect(key.questions).toEqual([]);
    expect(key.unsupported["live-agent"]).toBe(1);
  });

  it("asks nothing about an agent that reported done but whose process is still up", () => {
    const report: FixtureEvent = { at: 30, kind: "message", actor: "worker-1", target: SEAT, msgId: "r1", body: "Plan: done." };
    const key = keyFor({ events: [spawn, report], seen: ["spawned worker-1"] });

    expect(key.questions).toEqual([]);
  });
});

describe("an agent that teleported before the cut", () => {
  const teleport: FixtureEvent[] = [
    { at: 30, kind: "agent_handoff", actor: "worker-1", ref: "agent-1", msgId: "h1", body: "handoff", meta: { successor: "agent-2" } },
    { at: 31, kind: "agent_spawned", actor: "worker-1", target: "worker-1", msgId: "agent-2" },
    { at: 32, kind: "agent_stood_down", actor: "worker-1", ref: "agent-1" },
    { at: 33, kind: "agent_retired", actor: "agent-chat", ref: "agent-1" },
  ];

  it("reads it as running while its successor runs", () => {
    const key = keyFor({ events: [spawn, ...teleport], seen: [[20, "worker-1 exited its first plan"], [40, "worker-1 is working"]] });

    expect(answers(key, "live-agent")).toEqual(["yes"]);
  });

  it("does not ask when the only line about it says its old session ended", () => {
    const key = keyFor({ events: [spawn, ...teleport], seen: [[33, "worker-1 stood down"]] });

    expect(key.questions).toEqual([]);
  });

  it("reads it as stopped once its successor exits", () => {
    const exit: FixtureEvent = { at: 50, kind: "agent_exited", actor: "worker-1", ref: "agent-2" };
    const key = keyFor({ events: [spawn, ...teleport, exit], seen: [[51, "worker-1 exited"]] });

    expect(answers(key, "live-agent")).toEqual(["no"]);
  });
});

describe("the owner at the cut", () => {
  const ask: FixtureEvent = { at: 20, kind: "question", actor: SEAT, target: "human", msgId: "q1", body: "Ship the blue one?" };
  const answerAt = (at: number): FixtureEvent => ({ at, kind: "answer", actor: "human", target: SEAT, msgId: "a1", ref: "q1", body: "Yes, blue" });

  it("reads a question answered after the cut as still waiting", () => {
    const key = keyFor({ events: [ask, answerAt(70)], seen: ["asked, msg_id q1"] });

    expect(answers(key, "owner-question")).toEqual(["yes"]);
    expect(answers(key, "owner-decision")).toEqual([]);
  });

  it("asks nothing about a question the broker closed by itself", () => {
    const agedOut: FixtureEvent = { at: 30, kind: "resolution", actor: "broker", ref: "q1", body: "aged-out" };
    const key = keyFor({ events: [ask, agedOut], seen: ["asked, msg_id q1"] });

    expect(key.questions).toEqual([]);
  });

  it("reads a merge the owner approves after the cut as waiting, and asks about one subject once", () => {
    const key = keyFor({ pulls: [{ pr: 7, landedAt: 80, gate: { askedAt: 20, resolvedAt: 70 } }], seen: ["acme/widget#7 waits on the owner"] });

    expect(key.questions.map(({ kind, expected }) => ({ kind, expected }))).toEqual([{ kind: "owner-question", expected: "yes" }]);
  });
});

describe("the twelve questions", () => {
  it("evens out yes and no, and reports how far each kind fell short", () => {
    const pulls = Array.from({ length: 8 }, (_, index) => ({ pr: index + 1, landedAt: index < 4 ? 40 : 70 }));
    const seen = pulls.map(({ pr, landedAt }) => `acme/widget#${pr} ${landedAt === 40 ? "merged" : "is in review"}`);
    const workers = Array.from({ length: 4 }, (_, index) => ({ ...spawn, target: `worker-${index}`, msgId: `agent-${index}` }));
    const exits = workers.slice(0, 2).map((worker) => ({ at: 30, kind: "agent_exited", actor: worker.target, ref: worker.msgId }));
    const lines = workers.map((worker, index) => (index < 2 ? `${worker.target} exited` : `${worker.target} is working`));

    const key = keyFor({ events: [...workers, ...exits], pulls, seen: [...seen, ...lines] });

    expect(key.questions.map((question) => question.id)).toEqual(["p01", "p02", "p03", "p04", "p05", "p06"]);
    expect(key.questions.filter((question) => question.expected === "yes")).toHaveLength(3);
    expect(key.short).toEqual({ "live-agent": 0, "pull-request": 0, "reply-owed": 2, "owner-question": 2, "owner-decision": 2 });
  });
});

describe("store access", () => {
  const plan = (path: string, sql: string): string[] => {
    const db = new DatabaseSync(path);
    const params = Array.from({ length: sql.split("?").length - 1 }, () => "x");
    const steps = db.prepare(`explain query plan ${sql}`).all(...params).map((row) => String(row["detail"]));
    db.close();
    return steps.filter((step) => step.startsWith("SCAN"));
  };

  it("reaches every event row through an index", () => {
    const path = writeEvents(join(scratch, "events.db"), []);

    expect(Object.values(EVENT_QUERIES).flatMap((where) => plan(path, eventSql(where)))).toEqual([]);
  });

  it("reaches every run and gate through an index", () => {
    const path = writeFactory(join(scratch, "factory.sqlite3"), []);

    expect(Object.values(PULL_QUERIES).flatMap((sql) => plan(path, sql))).toEqual([]);
  });
});
