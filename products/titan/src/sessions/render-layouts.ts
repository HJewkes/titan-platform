import type { OpenedItermLayout } from "@titan-design/agent-surface";
import type { PaneLaunch, RestorePlan, SavedPane, SessionLayout } from "@titan-design/session-layout";
import type { listSaves } from "./save-files.js";
import { SKIP_AGENT_CHECK_HINT } from "./agents.js";
import { clean, formatAge, table } from "./text.js";

const whatIs = (pane: SavedPane | undefined): string => {
  if (pane === undefined) return "";
  if ("session" in pane) return pane.session.name ?? pane.session.id;
  return pane.kind === "remote" ? pane.title : "shell";
};

const whereOf = ({ cwd }: PaneLaunch): string => cwd ?? "home directory";

/** One line per saved pane, in the order of the save. */
export function renderPlan({ name, panes }: SessionLayout, { launches, skipped }: RestorePlan): string {
  const skips = new Map(skipped.map((skip) => [skip.pane, skip]));
  const rows = Object.entries(panes).map(([id, pane]) => {
    const launch = launches.get(id);
    if (launch !== undefined) return ["open", id, whatIs(pane), whereOf(launch)];
    const skip = skips.get(id);
    return ["skip", id, whatIs(pane), [skip?.detail, ...(skip?.command ? [`use: ${skip.command}`] : [])].join("; ")];
  });
  const shells = skipped.some(({ reason }) => reason === "shell") ? "--shells opens plain shells too.\n" : "";
  const agents = skipped.some(({ reason }) => reason === "agents-unknown") ? `To resume the sessions: ${SKIP_AGENT_CHECK_HINT}.\n` : "";
  return `Plan for "${clean(name)}": open ${launches.size}, skip ${skipped.length}\n${table(["DO", "PANE", "WHAT", "WHERE OR WHY"], rows)}${shells}${agents}`;
}

export function renderOpened({ opened, failed, unknown }: OpenedItermLayout, skipped: number): string {
  const lines = [
    ...failed.map(({ pane, reason }) => `${pane} did not open: ${reason}`),
    ...unknown.map(({ pane, reason }) => `${pane} may or may not have opened, so look before restoring again: ${reason}`),
    `Opened ${opened.length}, skipped ${skipped}, failed ${failed.length}, unknown ${unknown.length}.`,
  ];
  return lines.map((line) => `${clean(line)}\n`).join("");
}

export function renderSaves(saves: ReturnType<typeof listSaves>, now: Date): string {
  if (saves.length === 0) return "No saves.\n";
  const rows = saves.map(({ name, save }) => {
    if (save === null) return ["-", "-", "-", `${name} (cannot be read)`];
    const panes = Object.values(save.panes);
    const sessions = panes.filter((pane) => "session" in pane).length;
    return [formatAge(now.getTime() - Date.parse(save.savedAt)), String(panes.length), String(sessions), name];
  });
  return table(["AGE", "PANES", "SESSIONS", "NAME"], rows);
}
