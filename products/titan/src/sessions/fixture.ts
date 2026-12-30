import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../cli.js";
import type { SessionsPorts } from "./ports.js";

export const SESSION_A = "a0000000-0000-4000-8000-000000000001";
export const SESSION_B = "b0000000-0000-4000-8000-000000000002";
export const NOW = new Date("2026-01-01T12:00:00.000Z");
const STARTED_AT = Date.parse("2026-01-01T10:00:00.000Z");

export interface FakeSession {
  sessionId?: string;
  pid?: number;
  name?: string;
  cwd?: string;
  status?: string;
  waitingFor?: string;
}

/** A Mac in a temp dir: a home with one Claude account, a process table and an iTerm2 that answers. */
export class FakeMac {
  readonly home = mkdtempSync(join(tmpdir(), "titan-sessions-"));
  readonly configDir = join(this.home, ".claude");
  readonly dataDir = join(this.home, "Library", "Application Support", "titan-sessions");
  readonly scripts: string[] = [];
  /** Pid to tty, as `ps` prints it. */
  readonly ttys = new Map<number, string>();
  /** Pane UUID to tty. */
  readonly panes = new Map<string, string>();
  platform: NodeJS.Platform = "darwin";
  now = NOW;
  itermAnswers = true;
  psAnswers = true;
  focusAnswer = "@@focused@@";

  constructor() {
    mkdirSync(join(this.configDir, "sessions"), { recursive: true });
  }

  remove(): void {
    rmSync(this.home, { recursive: true, force: true });
  }

  start({ sessionId = SESSION_A, pid = 101, ...fields }: FakeSession = {}): void {
    const record = { sessionId, pid, cwd: "/example/project", status: "idle", statusUpdatedAt: NOW.getTime() - 5 * 60_000, startedAt: STARTED_AT, ...fields };
    writeFileSync(this.pidFile(pid), JSON.stringify(record));
    this.ttys.set(pid, `ttys${pid}`);
  }

  exit(pid = 101): void {
    rmSync(this.pidFile(pid));
    this.ttys.delete(pid);
  }

  pidFile(pid: number): string {
    return join(this.configDir, "sessions", `${pid}.json`);
  }

  writeTranscript(sessionId: string, records: Record<string, unknown>[]): void {
    const project = join(this.configDir, "projects", "-example-project");
    mkdirSync(project, { recursive: true });
    const lines = records.map((record) => JSON.stringify({ sessionId, timestamp: "2026-01-01T11:00:00.000Z", ...record }));
    writeFileSync(join(project, `${sessionId}.jsonl`), `${lines.join("\n")}\n`);
  }

  async run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const io = { stdout: (t: string) => (out += t), stderr: (t: string) => (err += t), env: {}, home: this.home, platform: this.platform };
    const code = await runCli(["sessions", ...args], { ...io, sessionsPorts: this.ports() });
    return { code, out, err };
  }

  private ports(): SessionsPorts {
    return {
      runAppleScript: async (script) => this.answer(script),
      probes: { isAlive: (pid) => this.ttys.has(pid), getCommand: () => "claude" },
      listTtys: async (pids) => {
        if (!this.psAnswers) throw new Error("ps failed");
        return pids.map((pid) => `  ${pid} ${this.ttys.get(pid) ?? "??"}\n`).join("");
      },
      now: () => this.now,
    };
  }

  private answer(script: string): string {
    this.scripts.push(script);
    if (!this.itermAnswers) throw new Error("osascript failed");
    if (script.includes("is running")) return "true";
    if (script.includes("@@focused@@")) return this.focusAnswer;
    const sessions = [...this.panes].map(([uuid, tty]) => `s|${uuid}|/dev/${tty}|120|40|Default|zsh`);
    return ["w|0|0|1200|800", "t|1", ...sessions, "@@end@@"].join("\n");
  }
}

export const finishedTurn = [
  { type: "user", message: { role: "user", content: "Example prompt" } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
];
