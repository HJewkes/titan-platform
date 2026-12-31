import type { Command } from "commander";
import { readItermLayout, type OpenedItermLayout } from "@titan-design/agent-surface";
import { buildSave, planRestore, sessionLayoutSchema, type MarksStore, type SessionLayout, type SessionMarks } from "@titan-design/session-layout";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { agentsBySession, SKIP_AGENT_CHECK_HINT } from "./agents.js";
import { findSession, SessionsRefused } from "./find-session.js";
import { findOccupants } from "./occupants.js";
import { onMac, warn, withStore, type SessionsIo } from "./on-mac.js";
import { itermAccess } from "./panes.js";
import { renderOpened, renderPlan, renderSaves } from "./render-layouts.js";
import { defaultConfigDir, openPlan, planFor, restoreFacts } from "./restore.js";
import { checkSaveName, listSaves, readSave, writeSave } from "./save-files.js";
import { syncStore, type SessionsHost } from "./snapshot.js";
import { clean } from "./text.js";
import type { TranscriptOwner } from "./transcripts.js";

const SESSION_ARGUMENT = "session id, the start of one, or a session name";
const SKIP_AGENT_CHECK = "--skip-agent-check";
const EXIT_INCOMPLETE = 1;

export function registerLayouts(sessions: Command, io: SessionsIo): void {
  sessions
    .command("save")
    .description("Save the open iTerm2 windows and the sessions in them under a name")
    .argument("<name>", "name of the save")
    .option("--force", "replace a save of the same name")
    .option(SKIP_AGENT_CHECK, "go on, with a warning, when agent-chat cannot say which sessions are its agents")
    .action((name: string, opts: SaveFlags) => onMac(io, () => save(name, opts, io)));
  sessions
    .command("saves")
    .description("List the saves, newest first")
    .action(() => onMac(io, async () => io.stdout(renderSaves(listSaves(io), io.ports.now()))));
  sessions
    .command("restore")
    .description("Open a save in new windows, resuming each session that is not already running")
    .argument("<name>", "name of the save")
    .option("--dry-run", "print the plan and open nothing")
    .option("--shells", "open plain shells and remote panes too; each restore opens them again")
    .option(SKIP_AGENT_CHECK, "go on, with a warning, when agent-chat cannot say which sessions are its agents")
    .action((name: string, opts: RestoreFlags) => onMac(io, () => restore(name, opts, io)));
  registerReopen(sessions, io);
}

/** The commands that open one session, without a save. */
function registerReopen(sessions: Command, io: SessionsIo): void {
  sessions
    .command("resume")
    .description("Reopen a recently closed session in a new window")
    .argument("<session>", SESSION_ARGUMENT)
    .option(SKIP_AGENT_CHECK, "go on, with a warning, when agent-chat cannot say which sessions are its agents")
    .action((wanted: string, opts: AgentCheckFlag) => onMac(io, () => resume(wanted, opts, io)));
  sessions
    .command("fork")
    .description("Open a copy of a running or recently closed session in a new window")
    .argument("<session>", SESSION_ARGUMENT)
    .action((wanted: string) => onMac(io, () => fork(wanted, io)));
}

interface AgentCheckFlag {
  skipAgentCheck?: boolean;
}

interface SaveFlags extends AgentCheckFlag {
  force?: boolean;
}

interface RestoreFlags extends AgentCheckFlag {
  dryRun?: boolean;
  shells?: boolean;
}

/** Keyed by session id. A session nobody marked has no entry. */
function marksOf(store: MarksStore, live: readonly LiveClaudeSession[]): Map<string, SessionMarks> {
  const isLive = (configDir: string, id: string): boolean => live.some((session) => session.sessionId === id && session.configDir === configDir);
  return new Map(store.list().flatMap(({ configDir, sessionId, marks }) => (isLive(configDir, sessionId) ? [[sessionId, marks]] : [])));
}

async function save(wanted: string, { force = false, skipAgentCheck = false }: SaveFlags, io: SessionsIo): Promise<void> {
  const name = checkSaveName(wanted);
  const { live, marks } = await withStore(io, async (store) => {
    const running = await syncStore(store, io);
    return { live: running, marks: marksOf(store, running) };
  });
  const layout = await readItermLayout(itermAccess(io));
  if (layout === undefined) throw new SessionsRefused("could not ask iTerm2 what is open, so nothing was saved");
  const agents = await agentsBySession(io, skipAgentCheck);
  const { occupants, unplaced } = await findOccupants(layout, live, agents ?? new Map(), io.ports);
  if (agents === null && unplaced.length < live.length) {
    throw new SessionsRefused(`agent roster unavailable, so an agent could be saved as a plain session; nothing was saved; ${SKIP_AGENT_CHECK_HINT}`);
  }
  if (occupants.size === 0) throw new SessionsRefused("iTerm2 has no open pane, so nothing was saved");
  const [versions, savedAt, host] = [await io.ports.readVersions(), io.ports.now(), io.ports.hostName()];
  const built = buildSave({ name, savedAt, host, versions, layout, occupants, marks, defaultConfigDir: defaultConfigDir(io) });
  writeSave(io, built, { force });
  io.stdout(`Saved "${name}": ${occupants.size} panes, ${live.length - unplaced.length} of them Claude sessions.\n`);
  for (const session of unplaced) warn(io, `not saved, because no iTerm2 pane shows it: ${session.name ?? "unnamed session"} (${session.sessionId})`);
}

/** Marks changed since the save are newer, so only a session with none gets the saved ones. */
async function applyMarks(saved: SessionLayout, { opened }: OpenedItermLayout, io: SessionsIo): Promise<void> {
  await withStore(io, async (store) => {
    const marked = new Set(store.list().map(({ configDir, sessionId }) => JSON.stringify([configDir, sessionId])));
    for (const { from } of opened) {
      const pane = saved.panes[from];
      const marks = saved.marks[from];
      if (marks === undefined || pane === undefined || !("session" in pane)) continue;
      const key = { configDir: pane.session.configDir ?? defaultConfigDir(io), sessionId: pane.session.id };
      const { tags, ...fields } = marks;
      if (!marked.has(JSON.stringify([key.configDir, key.sessionId]))) store.update(key, { ...fields, addTags: tags });
    }
  });
}

async function restore(name: string, { dryRun = false, shells = false, skipAgentCheck = false }: RestoreFlags, io: SessionsIo): Promise<void> {
  const saved = readSave(io, name);
  const plan = await planFor(saved, await agentsBySession(io, skipAgentCheck), { shells }, io);
  io.stdout(renderPlan(saved, plan));
  if (dryRun) return;
  if (plan.launches.size === 0) return io.stdout("Nothing to open.\n");
  const result = await openPlan(plan, { fork: false }, io);
  io.stdout(renderOpened(result, plan.skipped.length));
  if (result.failed.length + result.unknown.length > 0) io.setExitCode(EXIT_INCOMPLETE);
  await applyMarks(saved, result, io);
}

type Reopened = TranscriptOwner & { name: string | null };

/** A save of one window with one pane, so a single session goes through the same checks as a restore. */
function soloSave({ sessionId, configDir, cwd, name }: Reopened, host: SessionsHost): SessionLayout {
  const session = { id: sessionId, configDir: configDir === defaultConfigDir(host) ? null : configDir, name };
  return sessionLayoutSchema.parse({
    schema: "titan-session-layout/v1",
    name: "one session",
    savedAt: host.ports.now().toISOString(),
    host: host.ports.hostName(),
    versions: { claude: null, iterm2: null },
    windows: [{ bounds: { x: 100, y: 100, width: 1100, height: 700 }, tabs: [{ selected: true, fidelity: "exact", root: { pane: "p1" } }] }],
    panes: { p1: { kind: "claude", cwd, profile: "", columns: 80, rows: 24, session } },
    marks: {},
  });
}

async function openSolo(plan: ReturnType<typeof planRestore>, options: { fork: boolean }, io: SessionsIo): Promise<void> {
  const [skipped] = plan.skipped;
  if (skipped?.reason === "agents-unknown") throw new SessionsRefused(`${skipped.detail}; ${SKIP_AGENT_CHECK_HINT}`);
  if (skipped !== undefined) throw new SessionsRefused([skipped.detail, ...(skipped.command ? [`use: ${skipped.command}`] : [])].join("; "));
  const { failed, unknown } = await openPlan(plan, options, io);
  const [failure] = failed;
  if (failure !== undefined) throw new SessionsRefused(`iTerm2 did not open the window: ${failure.reason}`);
  const [doubt] = unknown;
  if (doubt !== undefined) throw new SessionsRefused(`the window may or may not have opened, so look before trying again: ${doubt.reason}`);
}

const labelOf = ({ name, sessionId }: Reopened): string => clean(name ?? sessionId);

async function resume(wanted: string, { skipAgentCheck = false }: AgentCheckFlag, io: SessionsIo): Promise<void> {
  const session = await withStore(io, async (store) => {
    const running = findSession(wanted, await syncStore(store, io));
    if (running !== null) throw new SessionsRefused(`${running[0].sessionId} is already running; use: titan sessions jump ${running[0].sessionId}`);
    return findSession(wanted, store.recentlyClosed(Number.MAX_SAFE_INTEGER))?.[0];
  });
  if (session === undefined) throw new SessionsRefused(`no recently closed session matches "${wanted}"`);
  await openSolo(await planFor(soloSave(session, io), await agentsBySession(io, skipAgentCheck), {}, io), { fork: false }, io);
  io.stdout(`Resumed ${labelOf(session)} in a new window\n`);
}

async function fork(wanted: string, io: SessionsIo): Promise<void> {
  const session = await withStore(io, async (store) => {
    const running = findSession(wanted, await syncStore(store, io));
    return (running ?? findSession(wanted, store.recentlyClosed(Number.MAX_SAFE_INTEGER)))?.[0];
  });
  if (session === undefined) throw new SessionsRefused(`no running or recently closed session matches "${wanted}"`);
  const solo = soloSave(session, io);
  // A fork gets its own id, so neither a running session nor an agent's identity is in its way.
  await openSolo(planRestore(solo, { live: [], panes: restoreFacts(solo, io) }), { fork: true }, io);
  io.stdout(`Forked ${labelOf(session)} into a new window\n`);
}
