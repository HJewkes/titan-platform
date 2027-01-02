import { chmodSync, cpSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A fake `agent-chat`: logs each call, serves `agent ls --json` from `roster.json`, and on a spawn or resume plays the
 * agent scripted in `behave/<name>.json`: an optional commit in its cwd, then transcript turns naming the commit.
 * With `unregistered` it records the agent as exited and exits 1, like a broker whose attach window ran out on a child it
 * left running; the test plays that child. With `hang` it never answers and leaves the roster as it was, like a broker that is slow to start the agent.
 */
const FAKE = `
const fs = require("fs"), path = require("path"), cp = require("child_process");
const dir = process.env.AGENT_CHAT_HOME, args = process.argv.slice(2);
const rosterPath = path.join(dir, "roster.json");
const roster = fs.existsSync(rosterPath) ? JSON.parse(fs.readFileSync(rosterPath, "utf8")) : [];
if (args[1] === "spawn" && args.includes("--help")) { process.stdout.write(fs.readFileSync(path.join(dir, "spawn-help.txt"), "utf8")); process.exit(0); }
const log = (extra) => fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ args, ...extra }) + "\\n");
if (args[1] === "ls") { log({}); process.stdout.write(JSON.stringify(roster)); process.exit(0); }
const name = args[2];
const behave = JSON.parse(fs.readFileSync(path.join(dir, "behave", name + ".json"), "utf8"));
if (behave.hang) { log({}); setTimeout(() => {}, 60_000); return; }
let row = roster.find((r) => r.name === name);
let brief;
if (args[1] === "spawn") {
  brief = fs.readFileSync(0, "utf8");
  row = { name, agentId: name, state: "exited", presence: "exited", status: "finished", profile: args[3], surface: "headless",
    cwd: process.cwd(), sessionId: "s-" + name, generation: 1, transcriptPath: path.join(dir, "t-" + name + ".jsonl") };
  roster.push(row);
}
const save = () => {
  // Rename, not truncate-and-write: a concurrent \`agent ls\` must see the old roster or the new one, never half of it.
  fs.writeFileSync(rosterPath + "." + process.pid, JSON.stringify(roster));
  fs.renameSync(rosterPath + "." + process.pid, rosterPath);
};
if (behave.unregistered) { log({}); save(); process.stderr.write(name + " never registered"); process.exit(1); }
const g = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { cwd: row.cwd, encoding: "utf8" }).trim();
log({ head: g("rev-parse", "HEAD"), brief });
if (behave.commit) { fs.writeFileSync(path.join(row.cwd, name + ".txt"), args[1]); g("add", "-A"); g("commit", "-qm", "work"); }
const head = g("rev-parse", "HEAD");
if (behave.pending) { row.presence = "live"; row.state = "live"; }
for (const turn of behave.turns || []) fs.appendFileSync(row.transcriptPath, turn.replace("{HEAD}", head) + "\\n");
save();
`;

/** Replaces the fake's roster the way the fake itself does, so a reader never sees a partial file. */
export function writeFakeRoster(dir: string, rows: readonly unknown[]): void {
  const staged = join(dir, `roster.json.${process.pid}`);
  writeFileSync(staged, JSON.stringify(rows));
  renameSync(staged, join(dir, "roster.json"));
}

/**
 * Writes the fake into `dir`, its AGENT_CHAT_HOME, with an empty `behave/` and a headless profile per name in
 * `profiles`, a `spawn --help` that lists `--worktree`, and returns the bin path.
 */
export function installAgentChatFake(dir: string, profiles: readonly string[]): string {
  mkdirSync(join(dir, "behave"));
  mkdirSync(join(dir, "profiles"));
  for (const profile of profiles) writeFileSync(join(dir, "profiles", `${profile}.json`), JSON.stringify({ surface: "headless" }));
  // Written beside the bin and copied in: exec of a file another thread may still hold open for writing fails with ETXTBSY.
  writeFileSync(join(dir, "agent-chat.staging"), `#!${process.execPath}\n${FAKE}`);
  chmodSync(join(dir, "agent-chat.staging"), 0o755);
  cpSync(join(dir, "agent-chat.staging"), join(dir, "agent-chat"));
  writeFileSync(join(dir, "spawn-help.txt"), "Usage: agent-chat agent spawn <name> <profile>\n  --cwd <dir>\n  --worktree <path>  adopt an existing worktree\n");
  return join(dir, "agent-chat");
}
