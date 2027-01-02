import { describe, expect, it } from "vitest";
import { buildSnapshot, type EventRow, type LineageLink, type PullRequestStateRow, type SnapshotCut, type SnapshotPorts } from "../recall-entry.js";

/** Event id and minute are the same number, so a row's place in the log is also its time. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const event = (eventId: number, kind: string, actor: string, over: Partial<EventRow> = {}): EventRow => ({
  eventId, at: at(eventId), kind, actor, target: null, msgId: `m${eventId}`, ref: null, body: null, meta: {}, ...over,
});
const message = (eventId: number, from: string, to: string, body: string, over: Partial<EventRow> = {}) => event(eventId, "message", from, { target: to, body, ...over });
const spawned = (eventId: number, by: string, name: string, meta: EventRow["meta"] = {}) => event(eventId, "agent_spawned", by, { target: name, msgId: `id-${name}`, meta });
/** agent-chat writes the brief as the body of the spawn row, whoever launched the agent and however. */
const launched = (eventId: number, by: string, name: string, brief: string, meta: EventRow["meta"] = {}) => ({ ...spawned(eventId, by, name, { surface: "tmux-window", ...meta }), body: brief });
const life = (eventId: number, kind: string, name: string) => event(eventId, kind, name, { ref: `id-${name}` });

const SESSION = "aaaa0001-0000-4000-8000-000000000000";
const PATH = "/transcripts/seat.jsonl";
const link = (over: Partial<LineageLink> = {}): LineageLink => ({
  agentName: "seat", agentId: "id-seat", sessionId: SESSION, transcriptPath: PATH, start: at(0), end: null, began: "spawn", compactionCuts: [], ...over,
});

const typed = (minute: number, text: string, over: object = {}) => JSON.stringify({ type: "user", timestamp: at(minute), promptSource: "typed", message: { role: "user", content: text }, ...over });
/** A tool call and its result, as the two lines a transcript holds. */
const ran = (minute: number, name: string, input: object, output: string, isError = false) => [
  JSON.stringify({ type: "assistant", timestamp: at(minute), message: { content: [{ type: "tool_use", id: `t${minute}`, name, input }] } }),
  JSON.stringify({ type: "user", timestamp: at(minute), message: { content: [{ type: "tool_result", tool_use_id: `t${minute}`, is_error: isError, content: [{ type: "text", text: output }] }] } }),
];
const CLAIM = "mcp__plugin_agent-chat_agent-chat__chat_claim";
const RELEASE = "mcp__plugin_agent-chat_agent-chat__chat_release";

interface World {
  events?: EventRow[];
  prs?: PullRequestStateRow[];
  lines?: string[];
  files?: Record<string, string[]>;
  lineage?: LineageLink[];
  cut?: Partial<SnapshotCut>;
}

function portsOver({ events = [], prs = [], lines = [], files = {} }: World): SnapshotPorts {
  return {
    eventsNaming: (names) => events.filter((e) => names.includes(e.actor) || names.includes(e.target ?? "")),
    eventsAbout: async (refs) => events.filter((e) => e.ref !== null && refs.includes(e.ref)),
    pullRequestStates: () => prs,
    transcriptLines: (path) => files[path] ?? (path === PATH ? lines : []),
  };
}
const sectionsAt = async (minute: number, world: World) => (await buildSnapshot(portsOver(world), world.lineage ?? [link()], { at: at(minute), ...world.cut })).sections;
const e = (eventId: number) => ({ kind: "event", eventId });
const t = (line: number) => ({ kind: "transcript", session8: "aaaa0001", line });

describe("buildSnapshot", () => {
  it("lists each spawned agent with its state at the cut and the first line of its last report", async () => {
    const events = [
      spawned(1, "seat", "busy"), life(2, "agent_attached", "busy"), message(3, "busy", "seat", "Started."), message(4, "busy", "seat", "\nHalf way.\nDetails."),
      spawned(5, "seat", "finished"), life(6, "agent_attached", "finished"), life(7, "agent_exited", "finished"), life(8, "agent_detached", "finished"),
      spawned(9, "other", "not-mine"), life(21, "agent_exited", "busy"),
    ];

    const { agents } = await sectionsAt(20, { events });

    expect(agents).toEqual([
      { name: "busy", agentId: "id-busy", state: "live", at: at(4), citation: e(1), report: { firstLine: "Half way.", at: at(4), citation: e(4) } },
      { name: "finished", agentId: "id-finished", state: "exited", at: at(7), citation: e(5), report: null },
    ]);
  });

  it("owes a message answered after the cut and not one answered before it", async () => {
    const events = [
      message(1, "peer", "seat", "Which port?"), message(2, "seat", "peer", "Port 80.", { ref: "m1" }),
      message(3, "peer", "seat", "Which host?"), message(30, "seat", "peer", "Host a.", { ref: "m3" }),
    ];

    expect((await sectionsAt(20, { events })).owed).toEqual([{ from: "peer", msgId: "m3", text: "Which host?", at: at(3), citation: e(3) }]);
    expect((await sectionsAt(40, { events })).owed).toEqual([]);
  });

  it("settles everything an asker sent before any later message to them, in whatever thread", async () => {
    const events = [
      message(1, "peer", "seat", "First"), message(2, "peer", "seat", "Second"), message(3, "seat", "peer", "Both done"),
      message(4, "peer", "seat", "Third"), message(5, "peer", "seat", "Fourth", { ref: "m3" }),
    ];

    expect((await sectionsAt(3, { events })).owed).toEqual([]);
    expect((await sectionsAt(20, { events })).owed.map((m) => m.msgId)).toEqual(["m4", "m5"]);
  });

  it("still owes the asker when the later message went to another peer, even on the same thread", async () => {
    const events = [message(1, "peer", "seat", "Which port?"), message(2, "seat", "other", "Peer asks which port", { ref: "m1" })];

    expect((await sectionsAt(20, { events })).owed.map((m) => m.msgId)).toEqual(["m1"]);
  });

  it.each([["notice", { kind: "ready-to-merge" }], ["question", { header: "Which one?" }], ["message", {}]])("settles what the owner sent once the seat answers with a %s", async (kind, meta) => {
    const events = [message(1, "human", "seat", "Status?", { meta: { source: "console" } }), event(2, kind, "seat", { target: "human", body: "Nearly done.", meta }), message(3, "human", "seat", "And now?", { meta: { source: "console" } })];

    expect((await sectionsAt(20, { events })).owed.map((m) => m.msgId)).toEqual(["m3"]);
  });

  it("still owes the owner when the notice is the broker's", async () => {
    const events = [message(1, "human", "seat", "Status?", { meta: { source: "console" } }), event(2, "notice", "agent-chat", { target: "human", body: "seat exited", meta: { event: "unreported-exit", agent: "seat" } })];

    expect((await sectionsAt(20, { events })).owed.map((m) => m.msgId)).toEqual(["m1"]);
  });

  it.each([
    ["the message before it", "Never mind, found it.", {}, [1, 2, 4, 5]],
    ["the message before it, on a later line", "Status: BLOCKED\n- Supersedes my last message. Which host?", {}, [1, 2, 4, 5]],
    ["the message it replies to", "Please disregard my question.", { ref: "m2" }, [1, 3, 4, 5]],
    ["the message whose id it gives", "Withdraw the merge request (aaaaaaaa).", {}, [2, 3, 4, 5]],
    ["nothing when the id is not the asker's own", "Withdraw my request bbbbbbbb.", {}, [1, 2, 3, 4, 5]],
    ["nothing when the line is about something else", "- ignore depth: 1 test fails", {}, [1, 2, 3, 4, 5]],
    ["nothing when the line is quoted", "> Never mind my question.", {}, [1, 2, 3, 4, 5]],
  ])("drops %s when the asker takes it back", async (_what, body, over, owed) => {
    const events = [
      message(1, "peer", "seat", "Merge it?", { msgId: "aaaaaaaa-0000-4000-8000-000000000000" }), message(2, "peer", "seat", "Which port?"), message(3, "peer", "seat", "Which host?"),
      message(4, "other", "seat", "Which key?", { msgId: "bbbbbbbb-0000-4000-8000-000000000000" }), message(5, "peer", "seat", body, over),
    ];

    expect((await sectionsAt(20, { events })).owed.map((m) => m.citation)).toEqual(owed.map(e));
  });

  it("owes nothing to broker notices, automation or a spawned agent's clean report", async () => {
    const events = [
      spawned(1, "seat", "worker"), message(2, "agent-chat", "seat", "worker exited"), message(3, "human", "seat", "Digest", { meta: { source: "shepherd" } }),
      message(4, "worker", "seat", "Status: DONE\nAll good."), message(5, "worker", "seat", "Status: BLOCKED\nNeed a key."),
    ];

    expect((await sectionsAt(20, { events })).owed.map((m) => m.msgId)).toEqual(["m5"]);
  });

  it("reports a pull request merged after the cut as open, and as merged once the cut passes the merge", async () => {
    const events = [message(1, "worker", "seat", "Status: DONE\nPR: acme/demo#7\nHead: abc1234")];
    const prs: PullRequestStateRow[] = [{ pr: "Acme/Demo#7", at: at(2), state: "open", head: "def5678" }, { pr: "Acme/Demo#7", at: at(30), state: "merged", head: "fff0000" }];

    const before = await sectionsAt(20, { events, prs });
    const after = await sectionsAt(40, { events, prs });

    expect(before.pullRequests).toEqual([{ pr: "acme/demo#7", opened: false, state: "open", stateRecorded: true, head: "def5678", at: at(2), citation: e(1) }]);
    expect(after.pullRequests.map((p) => [p.state, p.head])).toEqual([["merged", "fff0000"]]);
  });

  it("finds a pull request the session opened, and says when no row gave its state", async () => {
    const lines = ran(3, "Bash", { command: "gh pr create --title x" }, "Creating pull request\nhttps://github.com/acme/demo/pull/8");

    const { pullRequests } = await sectionsAt(20, { lines });

    expect(pullRequests).toEqual([{ pr: "acme/demo#8", opened: true, state: "open", stateRecorded: false, head: null, at: at(3), citation: t(1) }]);
  });

  it("takes an owner answer from before the cut as a decision, and leaves the question open when it came after", async () => {
    const events = [event(1, "question", "seat", { target: "human", body: "Ship it?" }), event(10, "answer", "human", { target: "seat", ref: "m1", body: "Yes" })];

    const answered = await sectionsAt(20, { events });
    const open = await sectionsAt(5, { events });

    expect(answered.decisions).toEqual([{ basis: "owner", by: "human", text: "Yes", question: "Ship it?", at: at(10), citation: e(10) }]);
    expect(answered.openQuestions).toEqual([]);
    expect(answered.answeredQuestions).toEqual([{ msgId: "m1", text: "Ship it?", at: at(10), citation: e(1), answer: { by: "human", text: "Yes", at: at(10), citation: e(10) } }]);
    expect([open.decisions, open.answeredQuestions]).toEqual([[], []]);
    expect(open.openQuestions).toEqual([{ msgId: "m1", text: "Ship it?", at: at(1), citation: e(1) }]);
  });

  it("keeps decider answers and endorsed messages as decisions until the owner overrules them", async () => {
    const events = [
      event(1, "question", "seat", { body: "A?" }), event(2, "question", "seat", { body: "B?" }),
      event(3, "decided", "decider", { target: "seat", ref: "m1", body: "A yes" }), event(4, "decided", "decider", { target: "seat", ref: "m2", body: "B yes" }),
      event(5, "answer", "human", { target: "seat", ref: "m2", body: "B no" }), message(6, "peer", "seat", "Go ahead", { meta: { provenance: "human-endorsed" } }),
    ];

    const { decisions, answeredQuestions } = await sectionsAt(20, { events });

    expect(decisions.map((d) => [d.basis, d.text])).toEqual([["decider", "A yes"], ["owner", "B no"], ["endorsed", "Go ahead"]]);
    expect(answeredQuestions.map((q) => q.answer.text)).toEqual(["A yes", "B no"]);
  });

  it("drops a dismissed question, and opens it again when the close was undone", async () => {
    const events = [
      event(1, "question", "seat", { body: "A?" }), event(2, "question", "seat", { body: "B?" }),
      event(3, "resolution", "human", { ref: "m1" }), event(4, "resolution", "agent-chat", { ref: "m2" }), event(5, "reopened", "human", { ref: "m4" }),
    ];

    expect((await sectionsAt(20, { events })).openQuestions.map((q) => q.msgId)).toEqual(["m2"]);
  });

  it("keeps only what the owner typed, not the brief, injected turns or automation", async () => {
    const events = [launched(0, "human", "seat", "Implement the thing."), message(6, "human", "seat", "From the console", { meta: { source: "console" } }), message(7, "human", "seat", "Digest", { meta: { source: "shepherd" } })];
    const lines = [
      typed(1, "Implement the thing."), typed(2, "Use the blue one."), "",
      typed(3, '<channel source="agent-chat" from="peer" msg_id="x">hello</channel>'), typed(4, "headless", { promptSource: "sdk" }), typed(5, "side", { isSidechain: true }),
      JSON.stringify({ type: "attachment", timestamp: at(8), attachment: { type: "queued_command", prompt: "And hurry." } }),
    ];

    const { ownerMessages } = await sectionsAt(20, { events, lines });

    expect(ownerMessages.map((m) => [m.text, m.citation])).toEqual([["Use the blue one.", t(2)], ["From the console", e(6)], ["And hurry.", t(7)]]);
  });

  it.each([
    ["a teleport's handoff", launched(1, "seat", "seat", "You are seat gen 2.\n\nOpen: merge #7.", { teleport_from: "id-old", generation: "2" }), "You are seat gen 2.\n\nOpen: merge #7."],
    ["a brief behind an initiative briefing", launched(1, "lead", "seat", "Fix the port.", { briefing: "demo", briefing_chars: "18" }), "# Initiative: demo\n\nFix the port.\n\nYou are on branch x."],
  ])("does not take %s for the owner's words", async (_what, spawn, prompt) => {
    const { ownerMessages } = await sectionsAt(20, { events: [spawn], lines: [typed(2, prompt), typed(3, "Use the blue one.")] });

    expect(ownerMessages.map((m) => m.text)).toEqual(["Use the blue one."]);
  });

  it.each(["unregistered session in /w/demo", null])("keeps the owner's first prompt to a session nobody briefed, whose spawn row says %j", async (body) => {
    const events = [{ ...spawned(1, "human", "seat", { origin: "adopted", depth: "0" }), body }];

    expect((await sectionsAt(20, { events, lines: [typed(2, "Fix the port.")] })).ownerMessages.map((m) => m.text)).toEqual(["Fix the port."]);
  });

  it("drops the brief of a resumed session wherever it arrives and keeps the prompts around it", async () => {
    const events = [
      { ...spawned(1, "human", "seat", { origin: "adopted" }), msgId: "id-first", body: "unregistered session in /w/demo" },
      launched(10, "lead", "seat", "Fix round: rename it.", { resumed_session: SESSION }),
    ];
    const lineage = [link({ agentId: "id-first", end: at(5) }), link({ start: at(10), began: "resume" })];
    const lines = [typed(2, "Order one"), typed(11, "Fix round: rename it."), typed(12, "Order two")];

    expect((await sectionsAt(20, { events, lineage, lines })).ownerMessages.map((m) => m.text)).toEqual(["Order one", "Order two"]);
  });

  it("lists the claims this launch still holds", async () => {
    const lines = [
      ...ran(1, CLAIM, { patterns: ["old/**"], worktree_path: "/w/old" }, "Claimed old/** in /w/old."),
      ...ran(11, CLAIM, { patterns: ["src/**"] }, "Claimed src/** in /w/a."), ...ran(12, CLAIM, { worktree_path: "/w/b" }, "Claimed the whole worktree in /w/b."),
      ...ran(13, CLAIM, { worktree_path: "/w/c" }, 'Refused: "peer" holds the whole worktree'), ...ran(14, RELEASE, { worktree_path: "/w/b" }, "Released."),
    ];
    const lineage = [link({ end: at(5) }), link({ start: at(10), began: "resume" })];

    expect((await sectionsAt(20, { lines, lineage })).claims).toEqual([{ worktreePath: null, patterns: ["src/**"], at: at(11), citation: t(3) }]);
    expect((await sectionsAt(20, { lines: [...lines, ...ran(15, RELEASE, {}, "Released.")], lineage })).claims).toEqual([]);
  });

  it("lists tasks and branches once each, by their last touch", async () => {
    const events = [spawned(0, "human", "seat", { task: "demo/DM-1", branch: "agent-chat/seat" }), spawned(2, "seat", "worker", { task: "DM-2", branch: "agent-chat/worker" })];
    const lines = [
      ...ran(3, "Bash", { command: "active-work task show demo DM-1" }, "ok"), ...ran(4, "Bash", { command: "git checkout -b feat/x" }, ""), ...ran(5, "Bash", { command: "git checkout -b feat/failed" }, "fatal", true),
    ];

    const { tasks, branches } = await sectionsAt(20, { events, lines });

    expect(tasks.map((x) => [x.id, x.citation])).toEqual([["DM-2", e(2)], ["DM-1", t(1)]]);
    expect(branches.map((x) => [x.id, x.citation])).toEqual([["agent-chat/seat", e(0)], ["feat/x", t(3)]]);
  });

  it("puts the inbox cursor at the newest message a receipt names and counts what came later", async () => {
    const events = [
      message(1, "peer", "seat", "a"), message(2, "peer", "seat", "b"), message(3, "peer", "seat", "c"),
      event(4, "inbox_read", "seat", { meta: { msgIds: "m1,m2" } }), event(5, "inbox_read", "peer", { meta: { msgIds: "m3" } }),
    ];

    expect((await sectionsAt(20, { events })).inboxCursor).toEqual([{ msgId: "m2", later: 1, at: at(2), citation: e(2) }]);
  });

  it("inherits what earlier generations owed but not what the owner typed to them", async () => {
    const files = { "/transcripts/g1.jsonl": [typed(2, "Old order")], [PATH]: [typed(12, "New order")] };
    const lineage = [link({ agentName: "impl", agentId: "g1", transcriptPath: "/transcripts/g1.jsonl", start: at(1) }), link({ start: at(10), began: "successor" })];
    const events = [message(0, "peer", "impl", "To an unrelated earlier holder"), message(3, "peer", "impl", "Owed by g1"), message(15, "peer", "impl", "To a later holder")];

    const { owed, ownerMessages } = await sectionsAt(20, { events, files, lineage });

    expect(owed.map((m) => m.text)).toEqual(["Owed by g1"]);
    expect(ownerMessages.map((m) => m.text)).toEqual(["New order"]);
  });

  it("is the same whether or not the ports return anything from after the cut", async () => {
    const before: World = { events: [spawned(1, "seat", "worker"), message(2, "peer", "seat", "Q"), message(3, "worker", "seat", "PR: acme/demo#7")], lines: [typed(4, "Order é")] };
    const later = [
      spawned(21, "seat", "late", { task: "DM-9" }), life(22, "agent_exited", "worker"), message(23, "seat", "peer", "A", { ref: "m2" }), message(24, "peer", "seat", "Q2"),
      event(25, "question", "seat", { body: "?" }), event(26, "inbox_read", "seat", { meta: { msgIds: "m2" } }), message(27, "worker", "seat", "PR: acme/demo#9"),
    ];
    const lines = [...before.lines!, typed(21, "Late"), ...ran(22, CLAIM, {}, "Claimed the whole worktree")];
    const prs: PullRequestStateRow[] = [{ pr: "acme/demo#7", at: at(28), state: "merged", head: null }];
    const lineage = [link(), link({ agentName: "next", start: at(30), began: "successor" })];

    const expected = await sectionsAt(20, before);

    expect(expected.ownerMessages).toHaveLength(1);
    expect(await sectionsAt(20, { events: [...before.events!, ...later], lines, prs, lineage })).toEqual(expected);
  });

  it("stops at the event id and byte offset when the clock cannot separate the cut", async () => {
    const events = [message(1, "peer", "seat", "In"), { ...message(2, "peer", "seat", "Out"), at: at(1) }];
    const lines = [typed(1, "Typed é before"), typed(1, "Typed after")];
    const byteOffset = Buffer.byteLength(`${lines[0]}\n`);

    const { owed, ownerMessages } = await sectionsAt(1, { events, lines, cut: { eventId: 1, byteOffset } });

    expect(owed.map((m) => m.text)).toEqual(["In"]);
    expect(ownerMessages.map((m) => m.text)).toEqual(["Typed é before"]);
  });

  it("refuses a cut that is no time or is older than the lineage", async () => {
    const attempt = (cut: SnapshotCut) => buildSnapshot(portsOver({}), [link({ start: at(5) })], cut).catch((error: unknown) => error);

    expect(await attempt({ at: "yesterday" })).toBeInstanceOf(RangeError);
    expect(await attempt({ at: at(1) })).toBeInstanceOf(RangeError);
  });
});
