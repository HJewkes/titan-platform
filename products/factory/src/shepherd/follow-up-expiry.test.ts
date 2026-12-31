import { silentLogger, type Logger } from "@titan-design/daemon";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { activeWorkExpiryTasks } from "./cleanup-ports.js";
import { expireFollowUps, FOLLOW_UP_EXPIRY_NOTE, startFollowUpExpirySweep } from "./follow-up-expiry.js";

const NOW = Date.parse("2026-06-30T12:00:00Z");
const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();

interface FakeTask {
  slug: string;
  id: string;
  status: string;
  severity?: string;
  created: string;
  tags?: string[];
  notes?: string;
  source?: string;
  parent?: string;
  dep?: string[];
}

const followUp = (id: string, over: Partial<FakeTask> = {}): FakeTask => ({
  slug: "demo",
  id,
  status: "open",
  severity: "low",
  created: daysAgo(29),
  tags: ["follow-up:DM-100"],
  source: "follow-up",
  ...over,
});

const plain = (id: string, over: Partial<FakeTask> = {}): FakeTask => ({ slug: "demo", id, status: "open", created: daysAgo(1), ...over });

const Body = z.object({ slug: z.string().optional(), id: z.string().optional(), status: z.string().optional(), value: z.string().optional() });

/** The four rpc commands the sweep uses, over an in-memory task list. */
function fakeDaemon(tasks: FakeTask[]) {
  const writes: string[] = [];
  const answer = (command: string, body: z.infer<typeof Body>): unknown => {
    if (command === "task.list") return { tasks: tasks.filter((task) => listed(task, body)) };
    const task = tasks.find((candidate) => candidate.slug === body.slug && candidate.id === body.id)!;
    writes.push(`${command} ${task.slug}/${task.id}`);
    if (command === "task.done") task.status = "done";
    else task.notes = body.value;
    return task;
  };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const command = String(url).split("/rpc/")[1]!;
    return new Response(JSON.stringify({ ok: true, data: answer(command, Body.parse(JSON.parse(String(init?.body)))) }));
  };
  return { writes, ports: activeWorkExpiryTasks({ origin: "http://127.0.0.1:1", fetch }) };
}

function listed(task: FakeTask, body: z.infer<typeof Body>): boolean {
  if (body.slug !== undefined && task.slug !== body.slug) return false;
  if (body.status === "closed") return task.status === "done" || task.status === "wont-do";
  return body.status === "all" || task.status === body.status;
}

const run = (tasks: FakeTask[], dryRun = false, log: Logger = silentLogger) => {
  const daemon = fakeDaemon(tasks);
  return { ...daemon, expired: () => expireFollowUps(daemon.ports, log, { now: () => NOW, dryRun }) };
};

describe("expireFollowUps", () => {
  it("closes a 29 day old low follow-up with a note and leaves a 27 day old one", async () => {
    const tasks = [followUp("DM-1"), followUp("DM-2", { created: daysAgo(27), notes: "kept" })];
    const sweep = run(tasks);

    await expect(sweep.expired()).resolves.toEqual(["demo/DM-1"]);

    expect(tasks[0]).toMatchObject({ status: "done", notes: FOLLOW_UP_EXPIRY_NOTE });
    expect(FOLLOW_UP_EXPIRY_NOTE).toContain("11-12");
    expect(tasks[1]).toMatchObject({ status: "open", notes: "kept" });
  });

  it("keeps the notes a task already had", async () => {
    const tasks = [followUp("DM-1", { notes: "from review" })];

    await run(tasks).expired();

    expect(tasks[0]!.notes).toBe(`from review\n${FOLLOW_UP_EXPIRY_NOTE}`);
  });

  it.each([
    ["an incident source", { source: "incident" }],
    ["medium severity", { severity: "medium" }],
    ["no severity", { severity: undefined }],
    ["no follow-up tag", { tags: ["factory"] }],
    ["a status other than open", { status: "icebox" }],
  ])("skips a task with %s", async (_name, over) => {
    const sweep = run([followUp("DM-1", over)]);

    await expect(sweep.expired()).resolves.toEqual([]);

    expect(sweep.writes).toEqual([]);
  });

  it.each([
    ["an open child", plain("DM-2", { parent: "DM-1" })],
    ["an open dependent", plain("DM-2", { dep: ["DM-1"] })],
    ["an open dependent in another initiative", plain("OT-2", { slug: "other", dep: ["DM-1"] })],
    ["an open child named by tag", plain("DM-2", { tags: ["parent:DM-1"] })],
    ["an unclosed child outside open", plain("DM-2", { status: "icebox", parent: "DM-1" })],
  ])("skips a task with %s", async (_name, other) => {
    const sweep = run([followUp("DM-1"), other]);

    await expect(sweep.expired()).resolves.toEqual([]);

    expect(sweep.writes).toEqual([]);
  });

  it.each(["done", "wont-do"])("closes a task whose only child is %s", async (status) => {
    const sweep = run([followUp("DM-1"), plain("DM-2", { status, parent: "DM-1" })]);

    await expect(sweep.expired()).resolves.toEqual(["demo/DM-1"]);
  });

  it("prints the ids and count of a dry run and writes nothing", async () => {
    const info = vi.fn();
    const sweep = run([followUp("DM-1"), followUp("DM-2")], true, { ...silentLogger, info });

    await expect(sweep.expired()).resolves.toEqual(["demo/DM-1", "demo/DM-2"]);

    expect(info).toHaveBeenCalledWith({ ids: ["demo/DM-1", "demo/DM-2"], count: 2 }, "follow-up expiry dry run");
    expect(sweep.writes).toEqual([]);
  });

  it("changes nothing on a second run", async () => {
    const sweep = run([followUp("DM-1")]);
    await sweep.expired();
    const first = [...sweep.writes];

    await expect(sweep.expired()).resolves.toEqual([]);

    expect(sweep.writes).toEqual(first);
  });

  it("closes the other tasks when one close fails", async () => {
    const tasks = [followUp("DM-1"), followUp("DM-2")];
    const { ports } = fakeDaemon(tasks);
    const warn = vi.fn();
    const done = async (slug: string, id: string) => (id === "DM-1" ? Promise.reject(new Error("refused")) : ports.done(slug, id));

    const closed = await expireFollowUps({ ...ports, done }, { ...silentLogger, warn }, { now: () => NOW });

    expect(closed).toEqual(["demo/DM-2"]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ task: "demo/DM-1" }), expect.any(String));
  });
});

describe("startFollowUpExpirySweep", () => {
  it("sweeps once at start", async () => {
    const tasks = [followUp("DM-1")];

    await startFollowUpExpirySweep(fakeDaemon(tasks).ports, silentLogger, () => NOW)!.stop();

    expect(tasks[0]!.status).toBe("done");
  });

  it("starts no sweep without ports", () => {
    expect(startFollowUpExpirySweep(undefined, silentLogger)).toBeUndefined();
  });
});
