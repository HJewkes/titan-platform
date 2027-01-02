import { afterEach, describe, expect, it } from "vitest";
import { invokeCommand } from "@titan-design/registry";
import { activeWorkClient } from "./active-work.js";
import { tasksCommands, type TaskDetail, type TasksResult } from "./tasks.js";
import { dataWith, startFakeDaemon, type FakeDaemon } from "./test-support.js";

// Synthetic records in active-work's wire shapes; nothing here comes from a real workspace.
const task = (id: string, fields: Record<string, unknown> = {}) => ({
  slug: "zeta", id, title: `Task ${id}`, priority: 1, status: "open", updated: "2031-03-01", ...fields,
});

const TASKS = [
  task("ZZ-1", { dep: ["ZZ-2"] }),
  task("ZZ-2", { status: "icebox" }),
  task("ZZ-3", { dep: ["ZZ-4"] }),
  task("ZZ-4", { status: "parked" }),
];

const STATUSES = [
  { id: "open", closed: false },
  { id: "done", closed: true },
  { id: "icebox", closed: false },
  { id: "parked", closed: false },
];

let daemon: FakeDaemon | undefined;

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

/** As active-work does, `task.list` answers one status, and open when none is named. */
function answer(command: string, args: Record<string, unknown>): unknown {
  if (command === "task.list") return { tasks: TASKS.filter((entry) => args.status === "all" || entry.status === (args.status ?? "open")) };
  if (command === "category.list") return STATUSES;
  if (command === "artifact.list") return { items: [] };
  if (command === "context.graph") return { references: [] };
  if (command === "list") return { sections: [], parse_errors: [] };
  throw new Error(`No answer for ${command}`);
}

async function invoke<T>(name: "work.tasks" | "work.task", args: Record<string, unknown>, key: string): Promise<T> {
  daemon = await startFakeDaemon({ ok: true }, answer);
  const source = { activeWork: activeWorkClient(daemon.port), sessions: { graphPath: "/nonexistent/graph.sqlite3" }, evidence: async () => [] };
  const { envelope } = await invokeCommand(tasksCommands(source)[name], args, { warnings: [], format: "json" });
  return dataWith<T>(envelope, key);
}

describe("a dependency on a live task that is not open", () => {
  it("blocks the listed task, and the dependency itself is not listed", async () => {
    const data = await invoke<TasksResult>("work.tasks", {}, "tasks");

    expect(data.tasks.map((row) => [row.id, row.stage, row.stageReason])).toEqual([
      ["ZZ-1", "blocked", "Depends on ZZ-2 (open)"],
      ["ZZ-3", "blocked", "Depends on ZZ-4 (open)"],
    ]);
  });

  it.each(["ZZ-1", "ZZ-3"])("blocks %s on its own page", async (id) => {
    const data = await invoke<TaskDetail>("work.task", { id }, "task");

    expect(data.task.stage).toBe("blocked");
  });
});
