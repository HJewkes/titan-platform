import { join } from "node:path";
import type { Command } from "commander";
import { focusItermSession } from "@titan-design/agent-surface";
import { appDirs } from "@titan-design/app-paths";
import { openMarksStore, type MarksStore } from "@titan-design/session-layout";
import { findSession, SessionsRefused } from "./find-session.js";
import { marksPatch, withMarkOptions, type MarkOptions } from "./mark-options.js";
import { locatePanes } from "./panes.js";
import { renderClosed, renderMarks, renderRows } from "./render.js";
import { matchesFilter, sessionRows } from "./rows.js";
import { carryMarks, liveSessions, syncStore, type SessionsHost } from "./snapshot.js";
import { clean, cleanJson } from "./text.js";

interface SessionsIo extends SessionsHost {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  setExitCode: (code: number) => void;
}

const EXIT_REFUSED = 1;
const EXIT_NOT_A_MAC = 2;
const EXIT_USAGE = 64;
const EXIT_SOFTWARE = 70;

export function registerSessions(program: Command, io: SessionsIo): void {
  const sessions = program.command("sessions").description("List, find and mark the Claude sessions running in iTerm2 on this Mac");
  sessions
    .command("ls")
    .description("List the running sessions with their status, background work, group and tags")
    .option("--filter <words>", "show sessions matching every word; #tag matches one whole tag")
    .option("--json", "print the sessions as one JSON object")
    .action((opts: ListOptions) => onMac(io, () => list(opts, io)));
  sessions
    .command("jump")
    .description("Bring the iTerm2 pane of a running session to the front")
    .argument("<session>", "session id, the start of one, or a session name")
    .action((wanted: string) => onMac(io, () => jump(wanted, io)));
  withMarkOptions(sessions.command("mark"))
    .description("Edit the group, order, star, colour, note and tags of a running or recently closed session")
    .argument("<session>", "session id, the start of one, or a session name")
    .action((wanted: string, opts: MarkOptions) => onMac(io, () => mark(wanted, opts, io)));
  sessions
    .command("closed")
    .description("List the sessions that closed in the last week, newest first")
    .action(() => onMac(io, () => closed(io)));
}

interface ListOptions {
  filter?: string;
  json?: boolean;
}

/** The platform check comes before any file is opened. An error may quote a file, so it is cleaned too. */
async function onMac(io: SessionsIo, run: () => Promise<void>): Promise<void> {
  const fail = (code: number, message: string): void => {
    io.stderr(`titan sessions: ${clean(message)}\n`);
    io.setExitCode(code);
  };
  if (io.platform !== "darwin") return fail(EXIT_NOT_A_MAC, `needs iTerm2 on macOS (this is ${io.platform}); nothing was written`);
  try {
    await run();
  } catch (error) {
    fail(error instanceof SessionsRefused ? EXIT_REFUSED : EXIT_SOFTWARE, error instanceof Error ? error.message : String(error));
  }
}

async function withStore(io: SessionsIo, use: (store: MarksStore) => Promise<void>): Promise<void> {
  const store = openMarksStore(join(appDirs("titan-sessions", io).data, "marks.sqlite3"));
  try {
    await use(store);
  } finally {
    store.close();
  }
}

const list = ({ filter = "", json }: ListOptions, io: SessionsIo): Promise<void> =>
  withStore(io, async (store) => {
    const rows = await sessionRows(await syncStore(store, io), store, io);
    const shown = rows.filter((row) => matchesFilter(row, filter));
    if (json) return io.stdout(`${cleanJson({ sessions: shown })}\n`);
    if (shown.length > 0) return io.stdout(renderRows(shown, io.ports.now()));
    io.stdout(rows.length === 0 ? "No running sessions.\n" : "No running session matches the filter.\n");
  });

async function jump(wanted: string, io: SessionsIo): Promise<void> {
  const found = findSession(wanted, await liveSessions(io));
  if (found === null) throw new SessionsRefused(`no running session matches "${wanted}"`);
  const paneOf = await locatePanes(found, io);
  const panes = found.map(paneOf);
  if (panes.some(({ state }) => state === "unknown")) throw new SessionsRefused("could not ask iTerm2 which pane the session is in");
  const open = panes.find((pane) => pane.state === "open");
  if (open === undefined) throw new SessionsRefused("no iTerm2 pane shows that session");
  const { runAppleScript } = io.ports;
  const outcome = await focusItermSession(open.uuid, { platform: io.platform, ...(runAppleScript ? { runAppleScript } : {}) });
  if (outcome === "gone") throw new SessionsRefused("the session's pane has just closed");
  if (outcome === undefined) throw new SessionsRefused("iTerm2 did not confirm the jump");
  io.stdout(`Jumped to ${clean(found[0].name ?? found[0].sessionId)}\n`);
}

async function mark(wanted: string, opts: MarkOptions, io: SessionsIo): Promise<void> {
  const patch = marksPatch(opts);
  if (patch === null) {
    io.stderr("titan sessions mark: name at least one edit, such as --star or --group <name>\n");
    return io.setExitCode(EXIT_USAGE);
  }
  await withStore(io, async (store) => {
    const live = await syncStore(store, io);
    const found = findSession(wanted, live) ?? findSession(wanted, store.recentlyClosed(Number.MAX_SAFE_INTEGER));
    if (found === null) throw new SessionsRefused(`no running or recently closed session matches "${wanted}"`);
    const [session] = found;
    // `syncStore` settles running sessions only, and a session marked first can inherit nothing later.
    carryMarks(store, session);
    io.stdout(renderMarks(session.name, store.update(session, patch)));
  });
}

const closed = (io: SessionsIo): Promise<void> =>
  withStore(io, async (store) => {
    await syncStore(store, io);
    const sessions = store.recentlyClosed();
    io.stdout(sessions.length === 0 ? "No recently closed sessions.\n" : renderClosed(sessions, (session) => store.get(session), io.ports.now()));
  });
