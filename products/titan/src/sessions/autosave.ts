import { isDeepStrictEqual } from "node:util";
import type { SessionLayout } from "@titan-design/session-layout";
import { captureLayout, sessionCount } from "./capture.js";
import { SessionsRefused } from "./find-session.js";
import { warn, type SessionsIo } from "./on-mac.js";
import type { SessionsPorts } from "./ports.js";
import { dropSave, listSaves, writeSave } from "./save-files.js";
import type { SessionsHost } from "./snapshot.js";

const KEEP = 10;
const RESERVED_PREFIX = "autosave-";
const AUTOSAVE_NAME = /^autosave-\d{8}T\d{9}Z$/;

const autosaveName = (at: Date): string => `${RESERVED_PREFIX}${at.toISOString().replace(/[-:.]/g, "")}`;

/** A named save under this prefix could be pruned as an autosave. macOS file names ignore case. */
export function refuseAutosaveName(name: string): void {
  if (!name.toLowerCase().startsWith(RESERVED_PREFIX)) return;
  throw new SessionsRefused(`names that start with "${RESERVED_PREFIX}" are kept for titan sessions autosave`);
}

/** Newest first. A file that cannot be read is left out, so it is never compared with, counted or deleted. */
const listAutosaves = (host: SessionsHost): SessionLayout[] =>
  listSaves(host).flatMap(({ name, save }) => (save !== null && AUTOSAVE_NAME.test(name) ? [{ ...save, name }] : []));

/** Leaves out the selected tab and remote pane titles, which change with nothing opened or closed. */
function contentOf({ host, windows, panes, marks }: SessionLayout) {
  return {
    host,
    windows: windows.map(({ bounds, tabs }) => ({ bounds, tabs: tabs.map(({ fidelity, root }) => ({ fidelity, root })) })),
    panes: Object.entries(panes).map(([id, pane]) => [id, pane.kind === "remote" ? { ...pane, title: null } : pane]),
    marks,
  };
}

function sameLayout(a: SessionLayout, b: SessionLayout): boolean {
  return isDeepStrictEqual(contentOf(a), contentOf(b));
}

/** Null when `ps` cannot say. The latest start wins when several copies run. */
async function itermStartedAt(ports: SessionsPorts): Promise<number | null> {
  const listing = await ports.listStartTimes().catch(() => "");
  const starts = [...listing.matchAll(/^\s*(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(?:.*\/)?iTerm2\s*$/gm)];
  const times = starts.map(([, start]) => Date.parse(`${start} UTC`)).filter((time) => !Number.isNaN(time));
  return times.length === 0 ? null : Math.max(...times);
}

/** Keeps the newest ten and the last one from before iTerm2 started, which small saves after a reboot would otherwise push out. */
async function pruneAutosaves(io: SessionsIo): Promise<void> {
  const startedAt = await itermStartedAt(io.ports);
  if (startedAt === null) return warn(io, "could not tell when iTerm2 started, so no old autosave was removed");
  const autosaves = listAutosaves(io);
  const beforeRestart = autosaves.find(({ savedAt }) => Date.parse(savedAt) < startedAt);
  for (const old of autosaves.slice(KEEP)) if (old !== beforeRestart) dropSave(io, old.name);
}

export async function autosave(io: SessionsIo): Promise<void> {
  const current = await captureLayout(autosaveName(io.ports.now()), { skipAgentCheck: false, rosterHint: "start agent-chat" }, io);
  // A default restore opens nothing from such a save, so ten of them would push out every useful one.
  if (sessionCount(current) === 0) throw new SessionsRefused("no iTerm2 pane holds a Claude session, so nothing was saved");
  const [newest] = listAutosaves(io);
  if (newest !== undefined && sameLayout(newest, current)) return io.stdout(`Nothing changed since "${newest.name}".\n`);
  writeSave(io, current, { force: false });
  io.stdout(`Saved "${current.name}": ${Object.keys(current.panes).length} panes, ${sessionCount(current)} of them Claude sessions.\n`);
  await pruneAutosaves(io);
}
