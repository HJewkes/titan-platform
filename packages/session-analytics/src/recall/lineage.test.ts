import { describe, expect, it } from "vitest";
import type { HandoffRecord } from "../events-db.js";
import { resolveLineage, type CompactionBoundary, type ExitRow, type LineageLink, type LineagePorts, type ResumeRow, type SpawnRow } from "../recall-entry.js";

/** Event id and minute are the same number, so a row's place in the log is also its time. */
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const spawn = (eventId: number, agentName: string, agentId: string, over: Partial<SpawnRow> = {}): SpawnRow => ({
  eventId, at: at(eventId), agentName, agentId, sessionId: `s-${agentId}`, teleportFrom: null, predecessor: null, ...over,
});
const resume = (eventId: number, agentId: string): ResumeRow => ({ eventId, at: at(eventId), agentId, sessionId: `s-${agentId}` });
const exit = (eventId: number, agentId: string): ExitRow => ({ eventId, at: at(eventId), agentId });
const handoff = (eventId: number, seat: string, predecessorId: string, successorId: string | null, committed = true): HandoffRecord => ({
  eventId, at: at(eventId), seat, predecessorId, successorId, committed,
});
const cut = (byteOffset: number, minute: number): CompactionBoundary => ({ byteOffset, at: at(minute) });

interface Rows {
  spawns: SpawnRow[];
  resumes?: ResumeRow[];
  handoffs?: HandoffRecord[];
  exits?: ExitRow[];
  cuts?: Record<string, CompactionBoundary[]>;
  gone?: string[];
}

function portsOver({ spawns, resumes = [], handoffs = [], exits = [], cuts = {}, gone = [] }: Rows): LineagePorts {
  return {
    spawns: () => spawns,
    resumes: () => resumes,
    handoffs: () => handoffs,
    exits: () => exits,
    transcriptPath: (sessionId) => (gone.includes(sessionId) ? null : `/transcripts/${sessionId}.jsonl`),
    compactions: async (path) => cuts[path.slice("/transcripts/".length, -".jsonl".length)] ?? [],
  };
}

const chain = (links: readonly LineageLink[]) => links.map((l) => [l.agentId, l.began]);
const spans = (links: readonly LineageLink[]) => links.map((l) => [l.start, l.end]);
const cuts = (links: readonly LineageLink[]) => links.map((l) => l.compactionCuts);

const THREE_GENERATIONS: Rows = {
  spawns: [spawn(1, "seat", "g1"), spawn(11, "seat", "g2", { teleportFrom: "g1" }), spawn(21, "seat", "g3", { teleportFrom: "g2" })],
  handoffs: [handoff(10, "seat", "g1", "g2"), handoff(20, "seat", "g2", "g3")],
  exits: [exit(12, "g1"), exit(22, "g2")],
};

/** As agent-chat writes it: the successor's spawn row names `teleportFrom` before the successor registers. */
const ABORTED_TELEPORT: Rows = {
  spawns: [spawn(1, "seat", "g1"), spawn(11, "seat", "dead", { teleportFrom: "g1" })],
  handoffs: [handoff(10, "seat", "g1", "dead", false)],
  exits: [exit(12, "dead")],
};

describe("resolveLineage", () => {
  it("lists a seat's three generations oldest first across two teleports", async () => {
    const links = await resolveLineage(portsOver(THREE_GENERATIONS), { agentId: "g3" });

    expect(links).toEqual([
      { agentName: "seat", agentId: "g1", sessionId: "s-g1", transcriptPath: "/transcripts/s-g1.jsonl", start: at(1), end: at(10), began: "spawn", compactionCuts: [] },
      { agentName: "seat", agentId: "g2", sessionId: "s-g2", transcriptPath: "/transcripts/s-g2.jsonl", start: at(11), end: at(20), began: "teleport", compactionCuts: [] },
      { agentName: "seat", agentId: "g3", sessionId: "s-g3", transcriptPath: "/transcripts/s-g3.jsonl", start: at(21), end: null, began: "teleport", compactionCuts: [] },
    ]);
  });

  it("stops at the subject, leaving out the generation that replaced it", async () => {
    const links = await resolveLineage(portsOver(THREE_GENERATIONS), { agentId: "g2" });

    expect(chain(links)).toEqual([["g1", "spawn"], ["g2", "teleport"]]);
  });

  it("finds a teleport through its committed handoff when the spawn row does not name one", async () => {
    const ports = portsOver({ spawns: [spawn(1, "seat", "g1"), spawn(11, "seat", "g2")], handoffs: [handoff(10, "seat", "g1", "g2")] });

    expect(chain(await resolveLineage(ports, { agentId: "g2" }))).toEqual([["g1", "spawn"], ["g2", "teleport"]]);
  });

  it("resolves a seat to the agent that kept it when its teleport was aborted", async () => {
    const links = await resolveLineage(portsOver(ABORTED_TELEPORT), { agentName: "seat" });

    expect(chain(links)).toEqual([["g1", "spawn"]]);
    expect(spans(links)).toEqual([[at(1), null]]);
  });

  it("puts the agent that kept the seat before a successor that names the seat", async () => {
    const ports = portsOver({ ...ABORTED_TELEPORT, spawns: [...ABORTED_TELEPORT.spawns, spawn(20, "seat-s1", "b", { predecessor: "seat" })] });

    const links = await resolveLineage(ports, { agentId: "b" });

    expect(chain(links)).toEqual([["g1", "spawn"], ["b", "successor"]]);
    expect(spans(links)).toEqual([[at(1), null], [at(20), null]]);
  });

  it("gives an aborted successor looked up by its own id no past", async () => {
    const links = await resolveLineage(portsOver(ABORTED_TELEPORT), { agentId: "dead" });

    expect(chain(links)).toEqual([["dead", "spawn"]]);
  });

  it("keeps the seat with the predecessor while its teleport is in progress", async () => {
    const links = await resolveLineage(portsOver({ ...ABORTED_TELEPORT, exits: [] }), { agentName: "seat" });

    expect(chain(links)).toEqual([["g1", "spawn"]]);
  });

  it("links only the retry when the first teleport failed, though both handoffs read as committed", async () => {
    const ports = portsOver({
      spawns: [...ABORTED_TELEPORT.spawns, spawn(21, "seat", "g2", { teleportFrom: "g1" })],
      handoffs: [handoff(10, "seat", "g1", "dead"), handoff(20, "seat", "g1", "g2")],
      exits: [exit(12, "dead"), exit(22, "g1")],
    });

    const links = await resolveLineage(ports, { agentName: "seat" });

    expect(chain(links)).toEqual([["g1", "spawn"], ["g2", "teleport"]]);
    expect(spans(links)).toEqual([[at(1), at(20)], [at(21), null]]);
    expect(chain(await resolveLineage(ports, { agentId: "dead" }))).toEqual([["dead", "spawn"]]);
  });

  it("keeps a session compacted twice as one link with both cuts in file order", async () => {
    const ports = portsOver({ spawns: [spawn(1, "worker", "w")], exits: [exit(30, "w")], cuts: { "s-w": [cut(9000, 20), cut(4000, 10)] } });

    const links = await resolveLineage(ports, { agentId: "w" });

    expect(chain(links)).toEqual([["w", "spawn"]]);
    expect(cuts(links)).toEqual([[4000, 9000]]);
  });

  it("gives a resumed worker a link per launch and each cut to the launch it fell in", async () => {
    const ports = portsOver({
      spawns: [spawn(1, "worker", "w")],
      resumes: [resume(20, "w"), resume(40, "w")],
      exits: [exit(10, "w"), exit(50, "w")],
      cuts: { "s-w": [cut(100, 5), cut(200, 25), cut(300, 45)] },
    });

    const links = await resolveLineage(ports, { agentId: "w" });

    expect(chain(links)).toEqual([["w", "spawn"], ["w", "resume"], ["w", "resume"]]);
    expect(spans(links)).toEqual([[at(1), at(10)], [at(20), at(40)], [at(40), at(50)]]);
    expect(links.map((l) => l.sessionId)).toEqual(["s-w", "s-w", "s-w"]);
    expect(cuts(links)).toEqual([[100], [200], [300]]);
  });

  it("links a new agent that was launched on an earlier agent's session as a resume", async () => {
    const ports = portsOver({ spawns: [spawn(1, "worker", "a"), spawn(20, "worker-fix", "b", { sessionId: "s-a" })], exits: [exit(10, "a")], cuts: { "s-a": [cut(100, 5), cut(200, 25)] } });

    const links = await resolveLineage(ports, { agentId: "b" });

    expect(chain(links)).toEqual([["a", "spawn"], ["b", "resume"]]);
    expect(cuts(links)).toEqual([[100], [200]]);
  });

  it("puts the predecessor a successor names before it", async () => {
    const ports = portsOver({ spawns: [spawn(1, "impl", "a"), spawn(20, "impl-s1", "b", { predecessor: "impl" })], exits: [exit(10, "a")] });

    const links = await resolveLineage(ports, { agentId: "b" });

    expect(links.map((l) => [l.agentName, l.agentId, l.began])).toEqual([["impl", "a", "spawn"], ["impl-s1", "b", "successor"]]);
    expect(spans(links)).toEqual([[at(1), at(10)], [at(20), null]]);
  });

  it("leaves out what the predecessor did after the successor took over", async () => {
    const ports = portsOver({
      spawns: [spawn(1, "impl", "a"), spawn(20, "impl-s1", "b", { predecessor: "impl" })],
      resumes: [resume(30, "a")],
      exits: [exit(10, "a")],
      cuts: { "s-a": [cut(100, 5), cut(200, 35)] },
    });

    const links = await resolveLineage(ports, { agentId: "b" });

    expect(chain(links)).toEqual([["a", "spawn"], ["b", "successor"]]);
    expect(cuts(links)).toEqual([[100], []]);
  });

  it("keeps a later holder of a reused seat name out of the earlier chain", async () => {
    const ports = portsOver({
      spawns: [spawn(1, "impl", "a"), spawn(20, "impl-s1", "b", { predecessor: "impl" }), spawn(30, "impl", "late")],
      exits: [exit(10, "a"), exit(25, "b")],
    });

    expect(chain(await resolveLineage(ports, { agentId: "b" }))).toEqual([["a", "spawn"], ["b", "successor"]]);
    expect(chain(await resolveLineage(ports, { agentId: "late" }))).toEqual([["late", "spawn"]]);
  });

  it("keeps a generation whose transcript is gone, with a null path", async () => {
    const links = await resolveLineage(portsOver({ ...THREE_GENERATIONS, gone: ["s-g2"], cuts: { "s-g1": [cut(70, 5)] } }), { agentId: "g3" });

    expect(links.map((l) => [l.sessionId, l.transcriptPath])).toEqual([
      ["s-g1", "/transcripts/s-g1.jsonl"],
      ["s-g2", null],
      ["s-g3", "/transcripts/s-g3.jsonl"],
    ]);
    expect(cuts(links)).toEqual([[70], [], []]);
  });

  it("keeps a predecessor the log has no spawn row for as a link with no start", async () => {
    const ports = portsOver({ spawns: [spawn(20, "impl-s1", "b", { predecessor: "impl" }), spawn(40, "seat", "g2", { teleportFrom: "g1" })] });

    const named = await resolveLineage(ports, { agentId: "b" });
    const teleported = await resolveLineage(ports, { agentId: "g2" });

    expect(named[0]).toEqual({ agentName: "impl", agentId: null, sessionId: null, transcriptPath: null, start: null, end: null, began: null, compactionCuts: [] });
    expect(teleported[0]).toEqual({ agentName: "seat", agentId: "g1", sessionId: null, transcriptPath: null, start: null, end: at(40), began: null, compactionCuts: [] });
  });

  it("finds the subject by the newest holder of a name or runner of a session", async () => {
    const ports = portsOver({ spawns: [spawn(1, "impl", "old"), spawn(20, "impl", "new")] });

    expect(chain(await resolveLineage(ports, { agentName: "impl" }))).toEqual([["new", "spawn"]]);
    expect(chain(await resolveLineage(ports, { sessionId: "s-old" }))).toEqual([["old", "spawn"]]);
    expect(await resolveLineage(ports, { sessionId: "s-unknown" })).toEqual([]);
  });

  it("ends when teleport rows point at each other", async () => {
    const ports = portsOver({ spawns: [spawn(1, "seat", "x", { teleportFrom: "y" }), spawn(2, "seat", "y", { teleportFrom: "x" })] });

    expect(chain(await resolveLineage(ports, { agentId: "y" }))).toEqual([["x", "teleport"], ["y", "teleport"]]);
  });
});
