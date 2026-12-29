import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { RequestAuth } from "@titan-design/daemon";
import { alarmKey, BY_REC_RESOLVER, depositItemId, type OwnerItemDeposit } from "@titan-design/owner-queue";
import { answerFileName, depositFileName, withdrawnFileName, writeAnswer, writeDeposit } from "@titan-design/owner-queue/spool";
import { withdrawDeposit } from "@titan-design/owner-queue/withdraw";
import { invokeCommand } from "@titan-design/registry";
import { roundQueueItems, spoolQueueItems } from "./approval-items.js";
import type { ConsoleContext } from "./owner-guard.js";
import { FIXTURE_ROUNDS } from "./round-fixtures.js";
import { withdrawRound } from "./round-withdraw.js";
import { readQueueRounds, type QueueRound } from "./rounds.js";
import { roundsSubmitCommands } from "./rounds-submit.js";

const ASKER = "pc-test-agent";
const OWNER = { class: "owner", id: "owner", channel: "console" };

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "console-approval-items-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fixtureRounds(prepare: (dir: string) => Promise<unknown> = async () => undefined): Promise<QueueRound[]> {
  const dir = path.join(root, "rounds");
  await cp(FIXTURE_ROUNDS.dir, dir, { recursive: true });
  await prepare(dir);
  return (await readQueueRounds({ dir })).rounds;
}

const roundOf = (rounds: readonly QueueRound[], id: string): QueueRound => {
  const round = rounds.find((each) => each.id === id);
  if (round === undefined) throw new Error(`no fixture round ${id}`);
  return round;
};

const SHOWN = "orbit-retry-r1";
const OWNER_CONTEXT: ConsoleContext = {
  warnings: [],
  format: "json",
  surface: "http",
  auth: { credential: "session", issuedAt: 1_000, peerLocal: false } satisfies RequestAuth,
  ownerWrites: true,
};

/** Answers the shown fixture round through rounds.submit, which marks the answer recommendationSeen. */
async function submitShown(dir: string): Promise<void> {
  const manifestSha256 = createHash("sha256").update(await readFile(path.join(dir, SHOWN, "round.json"))).digest("hex");
  const answer = { questionId: "ship-backoff", pick: "Ship", optionNotes: [{ option: "Don't ship", note: "Only if the cap regresses." }] };
  const args = { id: SHOWN, manifestSha256, headSha: "0123456789abcdef0123456789abcdef01234567", answers: [answer] };
  const { envelope } = await invokeCommand(roundsSubmitCommands({ dir })["rounds.submit"], args, OWNER_CONTEXT);
  if (!envelope.ok) throw new Error("the fixture submit was refused");
}

async function editFeedback(dir: string, edit: (feedback: Record<string, unknown>) => void): Promise<void> {
  const file = path.join(dir, SHOWN, "feedback.json");
  const feedback = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(file, "utf8")));
  edit(feedback);
  await writeFile(file, JSON.stringify(feedback));
}

function deposit(depositId: string): OwnerItemDeposit {
  return {
    depositId,
    asker: ASKER,
    kind: "decide",
    door: "two-way",
    summary: `Ship ${depositId} behind a flag?`,
    context: "The flag defaults off.",
    options: [
      { id: "yes", label: "Ship it" },
      { id: "no", label: "Hold" },
    ],
  };
}

describe("roundQueueItems", () => {
  it("asks an unsent after-answer round's questions with every recommendation hidden", async () => {
    const { open } = roundQueueItems([roundOf(await fixtureRounds(), "kiln-schedule-r2")]);

    expect(open.map((item) => item.id)).toContain("round:kiln-schedule-r2/ramp-default");
    const recommended = open.flatMap((item) => (item.recommended === undefined ? [] : [item.recommended]));
    expect(recommended.length).toBeGreaterThan(0);
    for (const each of recommended) expect(each.hidden).toBe(true);
  });

  it("gives a sent round's questions as answered with the owner's pick, never also as open", async () => {
    const items = roundQueueItems([roundOf(await fixtureRounds(), "kiln-schedule-r1")]);

    expect(items.open).toEqual([]);
    expect(items.answered).toHaveLength(1);
    expect(items.answered[0]).toMatchObject({ id: "round:kiln-schedule-r1/unit-start", status: "answered", answer: { optionId: "Celsius" } });
    expect(items.gaps).toEqual([]);
  });

  it("asks a round only review-schema 0.3 reads, its Ship question pinned to the head it names, with no gap", async () => {
    const items = roundQueueItems([roundOf(await fixtureRounds(), "td920-packet-r1")]);

    expect(items.gaps).toEqual([]);
    expect(items.open.map((item) => [item.id, item.kind])).toEqual([
      ["round:td920-packet-r1/bundle", "review"],
      ["round:td920-packet-r1/ship", "approve"],
    ]);
    expect(items.open[1]?.keys).toContain(`pr:acme/widgets#42@${"a1".repeat(20)}`);
  });

  it("lists a withdrawn round's questions as withdrawn, with their hidden picks kept hidden", async () => {
    const rounds = await fixtureRounds((dir) => withdrawRound(dir, "kiln-schedule-r2", "closed"));

    const items = roundQueueItems([roundOf(rounds, "kiln-schedule-r2")]);

    expect(items.open).toEqual([]);
    expect(items.withdrawn.map((each) => [each.item.status, each.was, each.pr, each.reason])).toContainEqual(["withdrawn", "open", "", "closed"]);
    for (const each of items.withdrawn) expect(each.item.recommended?.hidden ?? true).toBe(true);
  });

  it("keeps an answered round answered even when a withdrawn.json sits beside it", async () => {
    const rounds = await fixtureRounds((dir) => writeFile(path.join(dir, "kiln-schedule-r1", "withdrawn.json"), "{}"));

    const items = roundQueueItems([roundOf(rounds, "kiln-schedule-r1")]);

    expect(items.withdrawn).toEqual([]);
    expect(items.answered.map((item) => item.id)).toEqual(["round:kiln-schedule-r1/unit-start"]);
  });

  it("withdraws a round whose withdrawn.json does not parse, and ignores one that is a directory", async () => {
    const rounds = await fixtureRounds(async (dir) => {
      await writeFile(path.join(dir, "kiln-schedule-r2", "withdrawn.json"), "not json");
      await mkdir(path.join(dir, "orbit-retry-r1", "withdrawn.json"));
    });

    const garbled = roundQueueItems([roundOf(rounds, "kiln-schedule-r2")]);
    const directory = roundQueueItems([roundOf(rounds, "orbit-retry-r1")]);

    expect(garbled.open).toEqual([]);
    expect(new Set(garbled.withdrawn.map((each) => each.reason))).toEqual(new Set(["unreadable"]));
    expect(directory.withdrawn).toEqual([]);
    expect(directory.open.length).toBeGreaterThan(0);
  });

  it("keeps a round open and reports a gap when its feedback is for another unit", async () => {
    const sent = roundOf(await fixtureRounds(), "kiln-schedule-r1");
    if (sent.feedback === null) throw new Error("the kiln-schedule-r1 fixture has no feedback");
    const misfiled = { ...sent, feedback: { ...sent.feedback, unit: "orbit-retry" } };

    const items = roundQueueItems([misfiled]);

    expect(items.answered).toEqual([]);
    expect(items.open.map((item) => item.id)).toEqual(["round:kiln-schedule-r1/unit-start"]);
    expect(items.gaps).toEqual(["kiln-schedule-r1: feedback.json does not fit its round"]);
  });
});

describe("roundQueueItems with the console's own round fields", () => {
  const consoleFields = (round: QueueRound): QueueRound => {
    const [question] = round.manifest.questions;
    if (question?.kind !== "pick-one") throw new Error(`${round.id} opens with no pick-one question`);
    const planApprovals = [{ questionId: question.id, approve: question.options[0] ?? "", task: "example/TP-1", repo: "example-org/example-repo", gate: "skill" as const, scope: { paths: [".claude/skills/example/SKILL.md"] } }];
    return { ...round, manifest: { ...round.manifest, supersedes: ["older-r1"], planApprovals, byRec: { topic: "design" as const, spend: false, guarded: false } } };
  };

  it("asks an open round that supersedes others and binds plan approvals, with no gap", async () => {
    const plain = roundOf(await fixtureRounds(), SHOWN);

    const items = roundQueueItems([consoleFields(plain)]);

    expect(items.gaps).toEqual([]);
    expect(items.open.map((item) => item.id)).toEqual(roundQueueItems([plain]).open.map((item) => item.id));
    expect(items.open).not.toEqual([]);
  });

  it("records a sent feedback sheet that supersedes others and binds plan approvals as answered, with no gap", async () => {
    const plain = roundOf(await fixtureRounds(), "kiln-schedule-r1");
    const sheet = consoleFields(plain);

    const items = roundQueueItems([{ ...sheet, manifest: { ...sheet.manifest, kind: "feedback" } }]);

    expect(items.gaps).toEqual([]);
    expect(items.open).toEqual([]);
    expect(items.answered.map((item) => item.id)).toEqual(["round:kiln-schedule-r1/unit-start"]);
  });
});

describe("roundQueueItems reads review-schema 0.3 feedback (TP-3272)", () => {
  it("keeps a shown round answered through rounds.submit, so its question does not open again", async () => {
    const dir = path.join(root, "rounds");
    const rounds = await fixtureRounds(submitShown);
    const { gaps } = await readQueueRounds({ dir });

    const items = roundQueueItems([roundOf(rounds, SHOWN)]);

    expect(roundOf(rounds, SHOWN).feedback?.answers[0]).toMatchObject({ recommendationSeen: true, optionNotes: [{ option: "Don't ship" }] });
    expect(gaps.filter((gap) => gap.startsWith(SHOWN))).toEqual([]);
    expect(items.open).toEqual([]);
    expect(items.answered).toMatchObject([{ id: `round:${SHOWN}/ship-backoff`, status: "answered", answer: { optionId: "Ship" } }]);
  });

  it("still refuses a feedback.json with a key the schema does not know, keeping the round open", async () => {
    const rounds = await fixtureRounds(async (dir) => {
      await submitShown(dir);
      await editFeedback(dir, (feedback) => (feedback.foo = 1));
    });
    const { gaps } = await readQueueRounds({ dir: path.join(root, "rounds") });

    expect(roundOf(rounds, SHOWN).feedback).toBeNull();
    expect(gaps.join("\n")).toMatch(new RegExp(`^${SHOWN}: feedback\\.json: .*"foo"`, "m"));
  });
});

describe("spoolQueueItems", () => {
  let spool: string;

  beforeEach(() => {
    spool = path.join(root, "deposits");
  });

  it("gives a deposit with an answer file as answered and the other as open", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    await writeDeposit(spool, deposit("ask-2"));
    const answered = depositItemId(ASKER, "ask-2");
    await writeAnswer(spool, answered, { optionId: "yes", by: OWNER, at: "2031-03-02T10:00:00.000Z" });

    const items = await spoolQueueItems(spool);

    expect(items.open.map((item) => item.id)).toEqual([depositItemId(ASKER, "ask-1")]);
    expect(items.answered).toHaveLength(1);
    expect(items.answered[0]).toMatchObject({ id: answered, status: "answered", answer: { optionId: "yes", by: OWNER } });
    expect(items.gaps).toEqual([]);
  });

  it("lists a deposit an automation answered as decided, not answered", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    const by = { ...BY_REC_RESOLVER, channel: "console-sweep" };
    await writeAnswer(spool, depositItemId(ASKER, "ask-1"), { optionId: "yes", by, at: "2031-03-02T10:00:00.000Z" });

    const items = await spoolQueueItems(spool);

    expect(items.open).toEqual([]);
    expect(items.answered).toEqual([expect.objectContaining({ status: "decided", answer: expect.objectContaining({ by }) })]);
  });

  it("keeps a deposit open and reports a gap when its answer file is malformed", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    const id = depositItemId(ASKER, "ask-1");
    await writeFile(path.join(spool, answerFileName(id)), "{}");

    const items = await spoolQueueItems(spool);

    expect(items.open.map((item) => item.id)).toEqual([id]);
    expect(items.answered).toEqual([]);
    expect(items.gaps).toEqual([`${id}: its answer file is malformed`]);
  });

  it("reports a rejected spool file as a gap that does not quote its contents", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    await writeFile(path.join(spool, "junk.json"), "SECRET-PLANTED-TEXT {");

    const items = await spoolQueueItems(spool);

    expect(items.open).toHaveLength(1);
    expect(items.gaps).toEqual(["junk.json: not valid JSON"]);
    expect(JSON.stringify(items)).not.toContain("SECRET-PLANTED-TEXT");
  });

  it("answers an empty leg with no gaps when the spool does not exist yet", async () => {
    expect(await spoolQueueItems(spool)).toEqual({ open: [], answered: [], withdrawn: [], gaps: [] });
  });

  it("lists a deposit its seat withdrew as withdrawn with who withdrew it, never as open or answered", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    await writeDeposit(spool, deposit("ask-2"));
    const withdrawn = depositItemId(ASKER, "ask-2");
    await withdrawDeposit(spool, withdrawn, { reason: "obsolete", as: ASKER, actor: "seat-ops" });

    const items = await spoolQueueItems(spool);

    expect(items.open.map((item) => item.id)).toEqual([depositItemId(ASKER, "ask-1")]);
    expect(items.answered).toEqual([]);
    expect(items.withdrawn).toEqual([{ item: expect.objectContaining({ id: withdrawn, status: "withdrawn" }), was: "open", pr: "", reason: "obsolete", actor: "seat-ops" }]);
  });

  it("lists a withdrawal marked before actors were recorded with no actor", async () => {
    await writeDeposit(spool, deposit("ask-1"));
    const id = depositItemId(ASKER, "ask-1");
    await writeFile(path.join(spool, withdrawnFileName(id)), JSON.stringify({ reason: "resolved", by: ASKER, at: "2031-03-01T00:00:00Z" }));

    const items = await spoolQueueItems(spool);

    expect(items.withdrawn).toEqual([{ item: expect.objectContaining({ id }), was: "open", pr: "", reason: "resolved" }]);
    expect(items.gaps).toEqual([]);
  });

  it("collapses open repeats of one alarm into the newest, with the repeat count", async () => {
    const alarm = (depositId: string): OwnerItemDeposit => ({ ...deposit(depositId), keys: [alarmKey("console-update")] });
    const filed = { "fail-1": "2031-03-01T00:00:00Z", "fail-2": "2031-03-03T00:00:00Z", "fail-3": "2031-03-02T00:00:00Z" };
    for (const [depositId, at] of Object.entries(filed)) {
      await writeDeposit(spool, alarm(depositId));
      await utimes(path.join(spool, depositFileName(ASKER, depositId)), new Date(at), new Date(at));
    }
    await writeDeposit(spool, deposit("ask-1"));

    const items = await spoolQueueItems(spool);

    expect(items.open.map((item) => [item.id, item.repeats])).toEqual([
      [depositItemId(ASKER, "ask-1"), undefined],
      [depositItemId(ASKER, "fail-2"), 3],
    ]);
  });
});
