import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readLaunchPlan, type LaunchPlan } from "@titan-design/agent-surface";
import { runCli } from "../cli.js";
import type { ExecResult } from "../host/ports.js";
import type { SessionsPorts } from "./ports.js";
import type { SessionsHost } from "./snapshot.js";

export const SESSION_A = "a0000000-0000-4000-8000-000000000001";
export const SESSION_B = "b0000000-0000-4000-8000-000000000002";
export const NOW = new Date("2026-01-01T12:00:00.000Z");
const STARTED_AT = Date.parse("2026-01-01T10:00:00.000Z");

/** Whole JSONL lines, as Claude Code appends them. */
export const transcriptText = (sessionId: string, records: readonly Record<string, unknown>[]): string =>
  records.map((record) => `${JSON.stringify({ sessionId, timestamp: "2026-01-01T11:00:00.000Z", ...record })}\n`).join("");

interface FakeSession {
  sessionId?: string;
  pid?: number;
  name?: string;
  cwd?: string;
  status?: string;
  waitingFor?: string;
  startedAt?: number;
  configDir?: string;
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
  env: NodeJS.ProcessEnv = {};
  now = NOW;
  /** As `ps` prints it; undefined leaves iTerm2 out of the listing. */
  itermStart: string | undefined = "Thu Jan  1 09:00:00 2026";
  itermAnswers = true;
  psAnswers = true;
  focusAnswer = "@@focused@@";
  /** The pane the user is looking at; undefined while another app is in front. */
  focusedPane: string | undefined;
  /** Whether iTerm2 reports the one tab as the selected one. */
  tabSelected = true;
  /** What iTerm2 titles every pane. */
  paneTitle = "zsh";
  /** What `ps` calls the foreground program of a pane that runs no session, by tty. */
  readonly programs = new Map<string, string>();
  readonly agents: { name: string; sessionId: string }[] = [];
  agentChatAnswers = true;
  /** Set to have iTerm2 answer an open this way instead of opening the pane. */
  openAnswer: string | Error | undefined;
  /** False leaves an opened session without a pid file, as in its first moments. */
  opensAtOnce = true;
  /** Each pane opened, with the command iTerm2 was given and the plan that command names. */
  readonly opened: { command: string; script: string; plan: LaunchPlan }[] = [];

  readonly titanBin = join(this.home, "titan.mjs");
  /** Jobs launchd holds: label to the plist text it was loaded from. */
  readonly jobs = new Map<string, string>();
  readonly launchctlCalls: string[] = [];
  /** How often launchd still lists a job after its bootout, as a real one does for a moment. */
  unloadLag = 0;
  bootstrapError: string | undefined;

  /** What a running panel waits for before it stops. */
  stopSignal: Promise<void> = Promise.resolve();

  constructor() {
    mkdirSync(join(this.configDir, "sessions"), { recursive: true });
  }

  remove(): void {
    rmSync(this.home, { recursive: true, force: true });
  }

  start({ sessionId = SESSION_A, pid = 101, configDir = this.configDir, ...fields }: FakeSession = {}): void {
    const record = { sessionId, pid, cwd: "/example/project", status: "idle", statusUpdatedAt: NOW.getTime() - 5 * 60_000, startedAt: STARTED_AT, ...fields };
    mkdirSync(join(configDir, "sessions"), { recursive: true });
    writeFileSync(this.pidFile(pid, configDir), JSON.stringify(record));
    this.ttys.set(pid, `ttys${pid}`);
  }

  exit(pid = 101): void {
    rmSync(this.pidFile(pid), { force: true });
    this.ttys.delete(pid);
  }

  pidFile(pid: number, configDir = this.configDir): string {
    return join(configDir, "sessions", `${pid}.json`);
  }

  transcriptFile(sessionId: string, configDir = this.configDir): string {
    return join(configDir, "projects", "-example-project", `${sessionId}.jsonl`);
  }

  writeTranscript(sessionId: string, records: Record<string, unknown>[], configDir = this.configDir): void {
    const file = this.transcriptFile(sessionId, configDir);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, transcriptText(sessionId, records));
  }

  async run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const { ports, ...host } = this.host();
    const io = { stdout: (t: string) => (out += t), stderr: (t: string) => (err += t), titanBin: this.titanBin, ...host };
    const code = await runCli(["sessions", ...args], { ...io, sessionsPorts: ports });
    return { code, out, err };
  }

  host(): SessionsHost {
    return { env: this.env, home: this.home, platform: this.platform, ports: this.ports() };
  }

  private startTimes(): string {
    const helper = "Thu Jan  1 11:59:59 2026 /Applications/iTerm.app/Contents/MacOS/iTermServer";
    return this.itermStart === undefined ? helper : `${helper}\n${this.itermStart} /Applications/iTerm.app/Contents/MacOS/iTerm2`;
  }

  private ports(): SessionsPorts {
    return {
      runAppleScript: async (script, args = []) => this.answer(script, args),
      probes: { isAlive: (pid) => this.ttys.has(pid), getCommand: () => "claude" },
      listTtys: async (pids) => {
        if (!this.psAnswers) throw new Error("ps failed");
        return pids.map((pid) => `  ${pid} ${this.ttys.get(pid) ?? "??"}\n`).join("");
      },
      listProcesses: async () => {
        if (!this.psAnswers) throw new Error("ps failed");
        const sessions = [...this.ttys].map(([pid, tty]) => `${pid} ${tty} S+ /opt/example dir/claude`);
        const idle = [...this.panes.values()].map((tty, at) => `${900 + at} ${tty} Ss -zsh`);
        const programs = [...this.programs].map(([tty, program], at) => `${800 + at} ${tty} S+ ${program}`);
        return [...idle, ...sessions, ...programs].join("\n");
      },
      listStartTimes: async () => this.startTimes(),
      listCwds: async (pids) => pids.map((pid) => `p${pid}\nfcwd\nn${this.home}\n`).join(""),
      listAgents: async () => {
        if (!this.agentChatAnswers) throw new Error("no broker");
        return this.agents;
      },
      readVersions: async () => ({ claude: "0.0.0", iterm2: null }),
      launchctl: async (args) => this.launchctl(args),
      sleep: async () => undefined,
      stopSignal: () => this.stopSignal,
      hostName: () => "example-mac",
      launcher: () => ["/opt/example/node", "/opt/example/launch.js"],
      now: () => this.now,
    };
  }

  private leaving = 0;

  private launchctl([verb = "", target = "", file = ""]: string[]): ExecResult {
    this.launchctlCalls.push(verb);
    const failed = (code: number, stderr: string): ExecResult => ({ code, stdout: "", stderr });
    const label = target.split("/")[2] ?? "";
    if (verb === "bootstrap") {
      const text = readFileSync(file, "utf8");
      const wanted = /<key>Label<\/key>\s*<string>([^<]+)/.exec(text)?.[1] ?? "";
      if (this.bootstrapError !== undefined || this.jobs.has(wanted)) return failed(5, this.bootstrapError ?? "Bootstrap failed: 5: Input/output error");
      this.jobs.set(wanted, text);
    } else if (!this.jobs.has(label)) {
      return failed(113, "Could not find service");
    } else if (verb === "bootout") {
      this.leaving = this.unloadLag;
      if (this.leaving === 0) this.jobs.delete(label);
    } else if (this.leaving > 0 && --this.leaving === 0) {
      this.jobs.delete(label);
    }
    return { code: 0, stdout: "", stderr: "" };
  }

  /** Does what iTerm2 and the launcher would: opens a pane and runs the plan its command names. */
  private open(script: string, [command = ""]: readonly string[]): string {
    const file = /'([^']+plan\.json)'/.exec(command)?.[1] ?? "";
    const plan = readLaunchPlan(file);
    this.opened.push({ command, script, plan });
    if (this.openAnswer instanceof Error) throw this.openAnswer;
    if (this.openAnswer !== undefined) return this.openAnswer;
    const pid = 500 + this.opened.length;
    const [flag, sessionId = ""] = plan.args;
    if (plan.bin === "claude" && flag === "--resume" && !plan.args.includes("--fork-session") && this.opensAtOnce) {
      this.start({ sessionId, pid, cwd: plan.cwd, ...(plan.env.CLAUDE_CONFIG_DIR ? { configDir: plan.env.CLAUDE_CONFIG_DIR } : {}) });
    }
    this.panes.set(`PANE-${pid}`, `ttys${pid}`);
    return `@@opened@@|PANE-${pid}|${script.includes("create window") ? `win${pid}` : ""}`;
  }

  readSave(name: string): Record<string, unknown> {
    return JSON.parse(readFileSync(this.saveFile(name), "utf8"));
  }

  saveFile(name: string): string {
    return join(this.dataDir, "saves", `${name}.json`);
  }

  private answer(script: string, args: readonly string[]): string {
    this.scripts.push(script);
    if (!this.itermAnswers) throw new Error("osascript failed");
    if (script.includes("is running")) return "true";
    if (script.includes("@@focused@@")) return this.focusAnswer;
    if (script.includes("@@unfocused@@")) return this.focusedPane ?? "@@unfocused@@";
    if (/create (window|tab)|split (vertically|horizontally)/.test(script)) return this.open(script, args);
    const sessions = [...this.panes].map(([uuid, tty]) => `s|${uuid}|/dev/${tty}|120|40|Default|${this.paneTitle}`);
    return ["w|0|0|1200|800", `t|${this.tabSelected ? 1 : 0}`, ...sessions, "@@end@@"].join("\n");
  }
}

export const finishedTurn = [
  { type: "user", message: { role: "user", content: "Example prompt" } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
];
