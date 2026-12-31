import { afterEach, describe, expect, it } from "vitest";
import { EXIT } from "@titan-design/registry";
import { snapshotKey } from "@titan-design/rpc-client";
import { z } from "zod";
import { activeWorkClient } from "./active-work.js";
import { brokerReader } from "./broker.js";
import { fixtureActiveWork, fixtureAnswer, type FixtureOptions } from "./fixtures.js";
import { createConsoleRegistry, recordFirstPaint } from "./registry.js";
import { shepherdReader } from "./shepherd.js";
import { closedPort, dataWith, startFakeDaemon, type FakeDaemon } from "./test-support.js";
import { readInitiative, readNotes, readPortfolio, readRecord, searchRecords, type Portfolio } from "./work.js";

/** The export records no agents call, so this broker is never read. */
const NO_AGENTS = { broker: brokerReader({ port: 1, tokenPath: "/nonexistent/ui.token" }), eventsDbPath: "/nonexistent/events.db", seatPrefixes: [] };
const NO_SESSIONS = { graphPath: "/nonexistent/graph.sqlite3" };

interface InventoryAnswer {
  initiatives: Array<{ slug: string; total: { newest_mtime: string | null }; classes: Record<string, { newest_mtime: string | null }> }>;
}

function isInventory(answer: unknown): answer is InventoryAnswer {
  return typeof answer === "object" && answer !== null && "initiatives" in answer && Array.isArray(answer.initiatives);
}

function orbitClasses(answer: InventoryAnswer): InventoryAnswer["initiatives"][number]["classes"] {
  return answer.initiatives.find((entry) => entry.slug === "orbit-relay")!.classes;
}

let daemon: FakeDaemon | undefined;
let calls: string[] = [];

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  calls = [];
});

/** A synthetic active-work daemon on loopback, reached the way the console reaches the real one. */
async function fakeActiveWork(options: FixtureOptions = {}) {
  daemon = await startFakeDaemon({ ok: true }, (command, args) => {
    calls.push(command);
    return fixtureAnswer(command, args, options);
  });
  return activeWorkClient(daemon.port);
}

describe("the portfolio", () => {
  it("lists every initiative with its task rollup, record counts and newest activity", async () => {
    const { initiatives, personalKnown } = await readPortfolio(await fakeActiveWork());
    expect(personalKnown).toBe(true);
    expect(initiatives.map((row) => row.slug)).toEqual(["orbit-relay", "lantern-docs", "kiln-tools", "garden-plan", "atlas-archive"]);
    expect(initiatives[0]).toMatchObject({
      state: "focused",
      rank: 1,
      shipTarget: "2031-Q2",
      openTasks: 3,
      severityCounts: { critical: 1, high: 1, medium: 0, low: 1 },
      topTask: { id: "OR-12", title: "Retry a dropped handshake with backoff" },
      notes: 2,
      sources: 3,
      sessions: 2,
      newestActivity: "2031-03-04T16:20:00.000Z",
    });
  });

  it("dates newest activity from the whole workspace, so a file outside every record class still counts", async () => {
    const strayMtime = "2031-04-01T00:00:00.000Z";
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      const answer = fixtureAnswer(command, args);
      if (command !== "inventory" || !isInventory(answer)) return answer;
      const olderClassMtime = "2031-03-01T00:00:00.000Z";
      const olderClasses = Object.fromEntries(Object.entries(orbitClasses(answer)).map(([name, stat]) => [name, { ...stat, newest_mtime: olderClassMtime }]));
      const initiatives = answer.initiatives.map((entry) => (entry.slug === "orbit-relay" ? { ...entry, total: { ...entry.total, newest_mtime: strayMtime }, classes: olderClasses } : entry));
      return { ...answer, initiatives };
    });
    const { initiatives } = await readPortfolio(activeWorkClient(daemon.port));
    expect(initiatives.find((row) => row.slug === "orbit-relay")?.newestActivity).toBe(strayMtime);
  });

  it("carries each brief's task prefix, and none for a brief that names none", async () => {
    const { initiatives } = await readPortfolio(await fakeActiveWork());
    expect(Object.fromEntries(initiatives.map((row) => [row.slug, row.taskPrefix]))).toEqual({
      "orbit-relay": "OR",
      "lantern-docs": "LD",
      "kiln-tools": "KT",
      "garden-plan": "GP",
      "atlas-archive": undefined,
    });
  });

  it("leaves the prefix out when a brief cannot be read, and still lists the initiative", async () => {
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      if (command === "source.read" && args.slug === "kiln-tools") throw new Error("no brief");
      return fixtureAnswer(command, args);
    });
    const { initiatives } = await readPortfolio(activeWorkClient(daemon.port));
    expect(initiatives.find((row) => row.slug === "kiln-tools")).not.toHaveProperty("taskPrefix");
  });

  it("flags a personal initiative and still shows it", async () => {
    const { initiatives } = await readPortfolio(await fakeActiveWork());
    expect(initiatives.filter((row) => row.personal).map((row) => row.slug)).toEqual(["garden-plan"]);
  });

  it("flags an initiative as personal when active-work reports the charter unread but leaves human_only false", async () => {
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      const answer = fixtureAnswer(command, args);
      if (command !== "inventory") return answer;
      const inventory = z.looseObject({ initiatives: z.array(z.looseObject({})) }).parse(answer);
      return { ...inventory, human_only_known: false, initiatives: inventory.initiatives.map((entry) => ({ ...entry, human_only: false })) };
    });
    const activeWork = activeWorkClient(daemon.port);
    expect((await readPortfolio(activeWork)).initiatives.every((row) => row.personal)).toBe(true);
    expect((await readInitiative(activeWork, "orbit-relay")).initiative.personal).toBe(true);
    expect((await readPortfolio(activeWork, { excludePersonal: true })).initiatives).toEqual([]);
  });

  it("flags every initiative when active-work cannot say which are personal", async () => {
    const { initiatives, personalKnown } = await readPortfolio(await fakeActiveWork({ humanOnlyKnown: false }));
    expect(personalKnown).toBe(false);
    expect(initiatives.every((row) => row.personal)).toBe(true);
  });

  it("fails with an unavailable code when the active-work daemon is down", async () => {
    await expect(readPortfolio(activeWorkClient(await closedPort()))).rejects.toMatchObject({ code: EXIT.UNAVAILABLE });
  });
});

describe("an initiative", () => {
  it("carries its brief, open tasks, recent sessions, open loops, notes and sources", async () => {
    const detail = await readInitiative(await fakeActiveWork(), "orbit-relay");
    expect(detail.initiative).toMatchObject({ slug: "orbit-relay", state: "focused", personal: false });
    expect(detail.brief.body.startsWith("\n# Orbit relay")).toBe(true);
    expect(detail.tasks.map((task) => task.id)).toEqual(["OR-12", "OR-14", "OR-9"]);
    expect(detail.sessions[0]).toEqual({ filename: "2031-03-04-1500-relay-retry.md", started: "2031-03-04T15:00:00Z", ended: "2031-03-04T16:20:00Z", track: "canonical", title: "Handshake retry spike" });
    expect(detail.loops).toEqual([expect.objectContaining({ kind: "task", targetRef: "OR-12" })]);
    expect(detail.notes.map((note) => note.id)).toEqual(["orbit-relay:notes:2031-03-03-backoff-ceiling.md", "orbit-relay:notes:2031-02-27-station-clock-skew.md"]);
    expect(detail.sources.map((source) => source.filename)).toEqual(["deepdive-routing-table.md", "pr-41-handshake.md"]);
    expect(detail.nestedSources).toBe(1);
  });

  it("caps the open tasks at the limit, keeps the most urgent, and reports the full count", async () => {
    const detail = await readInitiative(await fakeActiveWork(), "orbit-relay", { taskLimit: 2 });
    expect(detail.tasks.map((task) => task.id)).toEqual(["OR-12", "OR-14"]);
    expect(detail.openTasks).toBe(3);
  });

  it("sends no absolute file path to the browser", async () => {
    const detail = await readInitiative(await fakeActiveWork(), "orbit-relay");
    expect(JSON.stringify(detail)).not.toContain("/synthetic/");
  });

  it("refuses a slug active-work does not list before reading any file", async () => {
    const activeWork = await fakeActiveWork();
    await expect(readInitiative(activeWork, "../elsewhere")).rejects.toMatchObject({ code: EXIT.NOINPUT });
    expect(calls).not.toContain("source.read");
  });
});

/** Answers the cross-initiative lists two rows at a time; each later page repeats the row before it, as when a file moves up between reads. */
function pagedAnswer(command: string, args: Record<string, unknown>): unknown {
  const answer = fixtureAnswer(command, args);
  const key = command === "note.list" ? "notes" : "sources";
  if (!args.all_initiatives || !["note.list", "source.list"].includes(command)) return answer;
  const rows = z.record(z.string(), z.array(z.unknown())).parse(answer)[key]!;
  const start = Number(args.cursor ?? 0);
  const end = start + 2;
  const truncated = end < rows.length;
  return { [key]: rows.slice(Math.max(0, start - 1), end), total: rows.length, truncated, next_cursor: truncated ? String(end) : null };
}

describe("the knowledge reads", () => {
  it("returns every note and source once when active-work answers in pages", async () => {
    const whole = await readNotes(fixtureActiveWork());
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      calls.push(command);
      return pagedAnswer(command, args);
    });
    const { records } = await readNotes(activeWorkClient(daemon.port));
    expect(records).toEqual(whole.records);
    expect(calls.filter((command) => command === "note.list")).toHaveLength(2);
    expect(calls.filter((command) => command === "source.list")).toHaveLength(2);
  });

  it("fails rather than showing part of the list when a cut answer has no cursor", async () => {
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      const answer = fixtureAnswer(command, args);
      return command === "source.list" ? Object.assign({ truncated: true }, answer) : answer;
    });
    await expect(readNotes(activeWorkClient(daemon.port))).rejects.toMatchObject({ code: EXIT.SOFTWARE });
  });

  it("lists notes and top-level sources across initiatives, each by its ref, newest change first", async () => {
    const { records } = await readNotes(await fakeActiveWork());
    expect(records.map((row) => row.ref)).toEqual([
      "note:orbit-relay/2031-03-03-backoff-ceiling.md",
      "note:lantern-docs/2031-02-28-chapter-order.md",
      "note:orbit-relay/2031-02-27-station-clock-skew.md",
      "source:orbit-relay/pr-41-handshake.md",
      "source:orbit-relay/deepdive-routing-table.md",
      "source:kiln-tools/deepdive-cone-chart.md",
      "note:garden-plan/2031-01-19-seed-list.md",
    ]);
    expect(records[1]).toMatchObject({ kind: "note", slug: "lantern-docs", type: "plan", changed: "2031-02-28" });
  });

  it("carries a note's tags and omits them for an untagged note", async () => {
    const noteList = z.object({ notes: z.array(z.object({ filename: z.string() }).passthrough()) });
    daemon = await startFakeDaemon({ ok: true }, (command, args) => {
      const answer = fixtureAnswer(command, args);
      if (command !== "note.list") return answer;
      const { notes } = noteList.parse(answer);
      return { notes: notes.map((note) => (note.filename === "2031-03-03-backoff-ceiling.md" ? { ...note, tags: ["retry", "backoff"] } : note)), errors: [] };
    });
    const { records } = await readNotes(activeWorkClient(daemon.port));
    const byRef = new Map(records.map((row) => [row.ref, row]));
    expect(byRef.get("note:orbit-relay/2031-03-03-backoff-ceiling.md")?.tags).toEqual(["retry", "backoff"]);
    expect(byRef.get("note:orbit-relay/2031-02-27-station-clock-skew.md")).not.toHaveProperty("tags");
    expect(byRef.get("source:orbit-relay/pr-41-handshake.md")).not.toHaveProperty("tags");
  });

  it("leaves personal records out when personal initiatives are excluded", async () => {
    const { records } = await readNotes(await fakeActiveWork(), { excludePersonal: true });
    expect(records.map((row) => row.slug)).not.toContain("garden-plan");
    expect(records).toHaveLength(6);
  });

  it("reads a note by ref with its frontmatter fields and body", async () => {
    const record = await readRecord(await fakeActiveWork(), "note:orbit-relay/2031-03-03-backoff-ceiling.md");
    expect(record).toMatchObject({ kind: "note", slug: "orbit-relay", file: "2031-03-03-backoff-ceiling.md", title: "Cap the backoff at thirty seconds", type: "decision", truncated: false });
    expect(record.body).toContain("stop growing at thirty seconds");
  });

  it("reads a source by ref under the initiative's sources directory, titled by its first heading", async () => {
    const record = await readRecord(await fakeActiveWork(), "source:orbit-relay/pr-41-handshake.md");
    expect(record).toMatchObject({ kind: "source", title: "Handshake rewrite", type: null, created: null });
    expect(record.body.startsWith("# Handshake rewrite")).toBe(true);
  });

  it("answers no-input for a record active-work cannot find", async () => {
    await expect(readRecord(fixtureActiveWork(), "note:orbit-relay/missing.md")).rejects.toMatchObject({ code: EXIT.NOINPUT });
  });

  it("refuses a ref that steps out of the sources directory before reading any file", async () => {
    await expect(readRecord(await fakeActiveWork(), "source:orbit-relay/../brief.md")).rejects.toMatchObject({ code: EXIT.DATAERR });
    expect(calls).toEqual([]);
  });

  it("refuses a personal record before reading it when personal initiatives are excluded", async () => {
    await expect(readRecord(await fakeActiveWork(), "note:garden-plan/2031-01-19-seed-list.md", { excludePersonal: true })).rejects.toMatchObject({ code: EXIT.NOINPUT });
    expect(calls).not.toContain("note.read");
  });

  it("returns search hits by ref, without personal ones when those are excluded", async () => {
    const activeWork = await fakeActiveWork();
    const all = await searchRecords(activeWork, "s");
    const kept = await searchRecords(activeWork, "s", { excludePersonal: true });
    expect(all.hits.map((hit) => hit.initiative)).toContain("garden-plan");
    expect(kept.hits.map((hit) => hit.initiative)).not.toContain("garden-plan");
    expect(kept.hits[0]).toEqual({ ref: expect.stringMatching(/^(note|source):/), class: expect.any(String), initiative: expect.any(String), title: expect.any(String), excerpt: expect.any(String) });
  });
});

describe("an export", () => {
  const exported = async (options: FixtureOptions = {}) =>
    createConsoleRegistry({ upstreams: [], agents: NO_AGENTS, sessions: NO_SESSIONS, inbox: { dir: "/nonexistent/inbox" }, rounds: { dir: "/nonexistent/rounds" }, shepherd: shepherdReader(1), activeWork: await fakeActiveWork(options), work: { excludePersonal: true } });

  it("records the portfolio without the personal initiative", async () => {
    const snapshot = await recordFirstPaint(await exported());
    const { initiatives } = dataWith<Portfolio>(snapshot.calls[snapshotKey("work.portfolio", {})], "initiatives");
    expect(initiatives.map((row) => row.slug)).toEqual(["orbit-relay", "lantern-docs", "kiln-tools", "atlas-archive"]);
    expect(JSON.stringify(snapshot)).not.toContain("garden-plan");
  });

  it("records no initiative at all when active-work cannot say which are personal", async () => {
    const snapshot = await recordFirstPaint(await exported({ humanOnlyKnown: false }));
    const { initiatives } = dataWith<Portfolio>(snapshot.calls[snapshotKey("work.portfolio", {})], "initiatives");
    expect(initiatives).toEqual([]);
  });

  it("refuses the detail of a personal initiative", async () => {
    await expect(readInitiative(await fakeActiveWork(), "garden-plan", { excludePersonal: true })).rejects.toThrow(/left out of exports/);
    expect(calls).not.toContain("source.read");
  });
});
