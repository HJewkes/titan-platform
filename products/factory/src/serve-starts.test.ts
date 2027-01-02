import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@titan-design/daemon";
import { partialFake } from "@titan-design/test-kit";
import type { WorkflowRunStore } from "@titan-design/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexFinishedRuns, recordServeStart, serveStartsHealth } from "./serve-starts.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "factory-starts-"));
  dirs.push(dir);
  return dir;
}

const at = (iso: string): Date => new Date(iso);

describe("serve start counts", () => {
  it("counts every start in the state directory and the unclean ones apart", () => {
    const dir = stateDir();

    recordServeStart(dir, { unclean: false, now: at("2026-10-08T01:00:00.000Z") });
    const second = recordServeStart(dir, { unclean: true, now: at("2026-10-08T02:00:00.000Z") });

    expect(second).toMatchObject({ startedAt: "2026-10-08T02:00:00.000Z", restartCount: 2, uncleanStartsTotal: 1, restartsToday: 2 });
  });

  it("starts the day's count again on a new UTC day and keeps the totals", () => {
    const dir = stateDir();
    recordServeStart(dir, { unclean: true, now: at("2026-10-07T23:59:00.000Z") });

    const next = recordServeStart(dir, { unclean: false, now: at("2026-10-08T00:01:00.000Z") });

    expect(next).toMatchObject({ restartCount: 2, uncleanStartsTotal: 1, restartsToday: 1 });
  });

  it("starts over from zero when the file is unreadable", () => {
    const dir = stateDir();
    writeFileSync(join(dir, "serve-starts.json"), "{not json");

    expect(recordServeStart(dir, { unclean: false, now: at("2026-10-08T01:00:00.000Z") })).toMatchObject({ restartCount: 1, uncleanStartsTotal: 0 });
  });

  it("reports uptime and no starts today once the day has turned", () => {
    const start = recordServeStart(stateDir(), { unclean: false, now: at("2026-10-08T23:00:00.000Z") });

    const health = serveStartsHealth(start, at("2026-10-09T00:30:00.500Z"));

    expect(health).toEqual({ startedAt: "2026-10-08T23:00:00.000Z", uptimeSeconds: 5400, restartCount: 1, uncleanStartsTotal: 0, restartsToday: 0 });
  });
});

describe("indexFinishedRuns", () => {
  const github = { status: () => "ok", refresh: async () => undefined };
  afterEach(() => void vi.restoreAllMocks());

  function runsWith(hasIndex: boolean, build: () => boolean) {
    const ensureFinishedIndex = vi.fn(build);
    return { ensureFinishedIndex, host: { runs: partialFake<WorkflowRunStore>({ hasFinishedIndex: () => hasIndex, ensureFinishedIndex }) } };
  }

  it("neither waits nor builds when the index is there", async () => {
    const refresh = vi.fn(async () => undefined);
    const { host, ensureFinishedIndex } = runsWith(true, () => false);

    await indexFinishedRuns(host, { ...github, refresh }, silentLogger);

    expect([refresh, ensureFinishedIndex].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
  });

  it("a stop signal that comes during the build is raised again only once the build ends", async () => {
    const order: string[] = [];
    vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
      order.push(`raised ${String(signal)}`);
      return true;
    });
    const { host } = runsWith(false, () => {
      process.emit("SIGTERM", "SIGTERM");
      order.push("built");
      return true;
    });

    await indexFinishedRuns(host, github, silentLogger, { indexSettleMs: 0 });

    expect(order).toEqual(["built", "raised SIGTERM"]);
  });

  it("a build that fails leaves the start going", async () => {
    const warn = vi.fn();
    const { host } = runsWith(false, () => {
      throw new Error("database is locked");
    });

    await indexFinishedRuns(host, github, { ...silentLogger, warn }, { indexSettleMs: 0 });

    expect(warn).toHaveBeenCalledOnce();
  });
});
