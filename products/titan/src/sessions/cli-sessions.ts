import type { Command } from "commander";
import { jumpToSession } from "./actions.js";
import { registerLayouts } from "./cli-layouts.js";
import { registerPanel } from "./cli-panel.js";
import { findSession, SessionsRefused } from "./find-session.js";
import { marksPatch, withMarkOptions, type MarkOptions } from "./mark-options.js";
import { onMac, warn, withStore, type SessionsIo } from "./on-mac.js";
import { renderClosed, renderMarks, renderRows } from "./render.js";
import { matchesFilter } from "./row-facts.js";
import { sessionRows } from "./rows.js";
import { carryMarks, observeLive, syncStore } from "./snapshot.js";
import { clean, cleanJson } from "./text.js";
import { transcriptLines, type TranscriptOwner } from "./transcripts.js";

const EXIT_USAGE = 64;

export function registerSessions(program: Command, io: SessionsIo): void {
  const sessions = program.command("sessions").description("List, find, mark, save and restore the Claude sessions running in iTerm2 on this Mac");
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
  registerLayouts(sessions, io);
  registerPanel(sessions, io);
}

interface ListOptions {
  filter?: string;
  json?: boolean;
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
  const { name, sessionId } = await withStore(io, async (store) => {
    const found = findSession(wanted, await syncStore(store, io));
    if (found === null) throw new SessionsRefused(`no running session matches "${wanted}"`);
    await jumpToSession(found, store, io);
    return found[0];
  });
  io.stdout(`Jumped to ${clean(name ?? sessionId)}\n`);
}

async function mark(wanted: string, opts: MarkOptions, io: SessionsIo): Promise<void> {
  const patch = marksPatch(opts);
  if (patch === null) {
    io.stderr("titan sessions mark: name at least one edit, such as --star or --group <name>\n");
    return io.setExitCode(EXIT_USAGE);
  }
  await withStore(io, async (store) => {
    // Not `syncStore`: the warning needs to know which live sessions had no stored marks.
    const { live, unsettled } = await observeLive(store, io);
    for (const running of unsettled) carryMarks(store, running);
    const found = findSession(wanted, live) ?? findSession(wanted, store.recentlyClosed(Number.MAX_SAFE_INTEGER));
    if (found === null) throw new SessionsRefused(`no running or recently closed session matches "${wanted}"`);
    const [session] = found;
    // `syncStore` settles running sessions only, and a session marked first can inherit nothing later.
    carryMarks(store, session);
    if (unsettled.some((running) => running === session)) warnUnknownLineage(session, io);
    io.stdout(renderMarks(session.name, store.update(session, patch)));
  });
}

function warnUnknownLineage(session: TranscriptOwner & { name: string | null }, io: SessionsIo): void {
  const lines = transcriptLines(session);
  if (lines !== null && lines.length > 0) return;
  const why = lines === null ? "unreadable" : "not written yet";
  warn(io, `cannot tell what ${session.name ?? session.sessionId} was branched from (its transcript is ${why}); marks from an earlier session will not be inherited later`);
}

const closed = (io: SessionsIo): Promise<void> =>
  withStore(io, async (store) => {
    await syncStore(store, io);
    const sessions = store.recentlyClosed();
    io.stdout(sessions.length === 0 ? "No recently closed sessions.\n" : renderClosed(sessions, (session) => store.get(session), io.ports.now()));
  });
