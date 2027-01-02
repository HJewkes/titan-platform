import { EXECUTION_PHASES, TERMINAL_EXECUTION_PHASES } from "@titan-design/agent-protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSessionGraph, type SessionGraph } from "./graph.js";
import { resolveOrigins, sessionsNeedingOrigin } from "./origin.js";

const ENDED = "2026-09-01T00:00:00.000Z";
const WITHIN_BOUND = "2026-09-30T23:59:59.000Z";
const PAST_BOUND = "2026-10-01T00:00:01.000Z";
const NON_TERMINAL = EXECUTION_PHASES.filter((phase) => !(TERMINAL_EXECUTION_PHASES as readonly string[]).includes(phase));

interface StoredRow { endedAt?: string | null; resolvedAt: string; phase: string | null; taskSource?: string | null; spawnedAt?: string | null }

let graph: SessionGraph;
beforeEach(() => { graph = openSessionGraph(":memory:"); });
afterEach(() => { graph.db.close(); });

function store({ endedAt = ENDED, resolvedAt, phase, taskSource = "none", spawnedAt = null }: StoredRow): void {
  graph.db.prepare("INSERT INTO session (session_id, ended_at) VALUES ('worker', ?)").run(endedAt);
  graph.db.prepare(`INSERT INTO session_origin (session_id, origin_system, task_source, spawned_at, resolved_at, execution_phase)
    VALUES ('worker', 'agent-chat', ?, ?, ?, ?)`).run(taskSource, spawnedAt, resolvedAt, phase);
}

describe("offering a session whose execution is in flight (TP-6688)", () => {
  it("stops once a recovery_required row is resolved past the bound, keeping its phase", async () => {
    const longAgo = new Date(Date.now() - 31 * 86_400_000).toISOString();
    store({ endedAt: longAgo, resolvedAt: longAgo, phase: "recovery_required" });
    const offeredBefore = sessionsNeedingOrigin(graph);

    await resolveOrigins(graph, () => ({ origins: { worker: { originSystem: "agent-chat", taskIds: [], executionPhase: "recovery_required" } } }));

    expect(offeredBefore).toEqual(["worker"]);
    expect(sessionsNeedingOrigin(graph)).toEqual([]);
    expect(graph.db.prepare("SELECT execution_phase FROM session_origin").get()).toEqual({ execution_phase: "recovery_required" });
  });

  it.each(NON_TERMINAL)("offers a %s row within the bound and not past it", (phase) => {
    store({ resolvedAt: WITHIN_BOUND, phase });
    const offeredWithin = sessionsNeedingOrigin(graph);
    graph.db.prepare("UPDATE session_origin SET resolved_at = ?").run(PAST_BOUND);

    expect(offeredWithin).toEqual(["worker"]);
    expect(sessionsNeedingOrigin(graph)).toEqual([]);
  });

  it("offers a row past the bound again when its transcript grows", () => {
    store({ resolvedAt: PAST_BOUND, phase: "recovery_required" });
    graph.db.prepare("UPDATE session SET ended_at = '2026-10-02T00:00:00.000Z'").run();

    expect(sessionsNeedingOrigin(graph)).toEqual(["worker"]);
  });

  it("measures a null ended_at from spawned_at", () => {
    store({ endedAt: null, spawnedAt: ENDED, resolvedAt: WITHIN_BOUND, phase: "running" });
    const offeredWithin = sessionsNeedingOrigin(graph);
    graph.db.prepare("UPDATE session_origin SET resolved_at = ?").run(PAST_BOUND);

    expect(offeredWithin).toEqual(["worker"]);
    expect(sessionsNeedingOrigin(graph)).toEqual([]);
  });

  it("does not offer a row with neither ended_at nor spawned_at until its transcript has a timestamp", () => {
    store({ endedAt: null, resolvedAt: WITHIN_BOUND, phase: "running" });
    const offeredWithoutTime = sessionsNeedingOrigin(graph);
    graph.db.prepare("UPDATE session SET ended_at = ?").run(ENDED);

    expect(offeredWithoutTime).toEqual([]);
    expect(sessionsNeedingOrigin(graph)).toEqual(["worker"]);
  });

  it("reads an ended_at stored without milliseconds", () => {
    store({ endedAt: "2026-09-01T00:00:00Z", resolvedAt: PAST_BOUND, phase: "running" });

    expect(sessionsNeedingOrigin(graph)).toEqual([]);
  });

  it("still offers a row past the bound whose task_source is null", () => {
    store({ resolvedAt: PAST_BOUND, phase: "recovery_required", taskSource: null });

    expect(sessionsNeedingOrigin(graph)).toEqual(["worker"]);
  });

  it("still offers a session with no origin row", () => {
    graph.db.prepare("INSERT INTO session (session_id, ended_at) VALUES ('worker', ?)").run(ENDED);

    expect(sessionsNeedingOrigin(graph)).toEqual(["worker"]);
  });

  it.each([...TERMINAL_EXECUTION_PHASES, null])("does not offer a row whose phase is %s", (phase) => {
    store({ resolvedAt: WITHIN_BOUND, phase });

    expect(sessionsNeedingOrigin(graph)).toEqual([]);
  });
});
