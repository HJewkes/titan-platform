import { focusItermSession } from "@titan-design/agent-surface";
import { planRestore, sessionLayoutSchema, type MarksStore, type RestorePlan, type SessionLayout } from "@titan-design/session-layout";
import type { LiveClaudeSession } from "@titan-design/session-read/live";
import { SKIP_AGENT_CHECK_HINT } from "./agents.js";
import { SessionsRefused } from "./find-session.js";
import { itermAccess, locatePanes } from "./panes.js";
import { defaultConfigDir, openPlan, restoreFacts } from "./restore.js";
import type { SessionsHost } from "./snapshot.js";
import type { TranscriptOwner } from "./transcripts.js";

/**
 * Brings the pane of one session to the front and records the look. `found` is every process that
 * runs the session, each already recorded by `observe`.
 */
export async function jumpToSession(found: readonly [LiveClaudeSession, ...LiveClaudeSession[]], store: MarksStore, host: SessionsHost): Promise<void> {
  const paneOf = await locatePanes(found, host);
  const panes = found.map(paneOf);
  if (panes.some(({ state }) => state === "unknown")) throw new SessionsRefused("could not ask iTerm2 which pane the session is in");
  const open = panes.find((pane) => pane.state === "open");
  if (open === undefined) throw new SessionsRefused("no iTerm2 pane shows that session");
  const outcome = await focusItermSession(open.uuid, itermAccess(host));
  if (outcome === "gone") throw new SessionsRefused("the session's pane has just closed");
  if (outcome === undefined) throw new SessionsRefused("iTerm2 did not confirm the jump");
  store.markLookedAt(found[0], host.ports.now());
}

export type Reopened = TranscriptOwner & { name: string | null };

/** A save of one window with one pane, so a single session goes through the same checks as a restore. */
export function soloSave({ sessionId, configDir, cwd, name }: Reopened, host: SessionsHost): SessionLayout {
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

export async function openSolo(plan: RestorePlan, options: { fork: boolean }, host: SessionsHost): Promise<void> {
  const [skipped] = plan.skipped;
  if (skipped?.reason === "agents-unknown") throw new SessionsRefused(`${skipped.detail}; ${SKIP_AGENT_CHECK_HINT}`);
  if (skipped !== undefined) throw new SessionsRefused([skipped.detail, ...(skipped.command ? [`use: ${skipped.command}`] : [])].join("; "));
  const { failed, unknown } = await openPlan(plan, options, host);
  const [failure] = failed;
  if (failure !== undefined) throw new SessionsRefused(`iTerm2 did not open the window: ${failure.reason}`);
  const [doubt] = unknown;
  if (doubt !== undefined) throw new SessionsRefused(`the window may or may not have opened, so look before trying again: ${doubt.reason}`);
}

/** Opens a copy of a session in a new window, once. */
export async function forkSession(session: Reopened, host: SessionsHost): Promise<void> {
  const solo = soloSave(session, host);
  // A fork gets its own id, so neither a running session nor an agent's identity is in its way.
  await openSolo(planRestore(solo, { live: [], panes: restoreFacts(solo, host) }), { fork: true }, host);
}
