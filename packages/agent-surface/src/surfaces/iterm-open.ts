import { isObjectLike } from "@titan-design/rpc-protocol/narrow";
import type { LaunchPlan } from "../types.js";
import { paneCommand, type Launcher } from "./command.js";
import { unescapeField, type ItermAccess, type ItermBounds } from "./iterm-layout.js";
import { FAILED, OPENED, OPEN_TAB, OPEN_WINDOW, SHOW_TAB, SPLIT_PANE } from "./iterm-open-scripts.js";
import { FIELD_SEPARATOR } from "./iterm-scripts.js";
import { OSASCRIPT_TIMEOUT_MS, osascript, requireIterm } from "./iterm.js";
import type { AppleScriptRunner } from "./options.js";

export interface ItermPaneNode {
  /** The saved session's UUID, which also names its launch plan. */
  pane: string;
  /** Absent means iTerm2's default profile. */
  profileName?: string;
}

/** `vertical` puts the children side by side, `horizontal` stacks them, as iTerm2 names its splits. */
export interface ItermSplitNode {
  split: "vertical" | "horizontal";
  children: ItermLayoutNode[];
}

export type ItermLayoutNode = ItermPaneNode | ItermSplitNode;

export interface SavedItermTab {
  root: ItermLayoutNode;
  /** The tab its window shows once everything is open. */
  selected?: boolean;
}

export interface SavedItermWindow {
  bounds: ItermBounds;
  tabs: SavedItermTab[];
}

export interface SavedItermLayout {
  windows: SavedItermWindow[];
}

export interface UnopenedPane {
  pane: string;
  reason: string;
}

export interface OpenedItermLayout {
  /** Saved UUID to new UUID, in the order the panes opened. */
  opened: { from: string; to: string }[];
  failed: UnopenedPane[];
  /** iTerm2 gave no clear answer, so the pane may be open. Opening it again could start its plan twice. */
  unknown: UnopenedPane[];
}

/** A script and the arguments it takes after the pane's command and profile name. */
interface Placement {
  script: string;
  args: string[];
}

interface Job {
  plans: ReadonlyMap<string, LaunchPlan>;
  launcher: Launcher;
  run: AppleScriptRunner;
  tried: Set<string>;
  result: OpenedItermLayout;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Why a script got no answer. An `execFile` message is avoided because it quotes the whole script. */
const rejectionReason = (err: unknown): string => {
  if (!isObjectLike(err)) return String(err);
  if (typeof err.stderr === "string" && err.stderr.trim() !== "") return err.stderr.trim();
  if (err.killed === true) return `iTerm2 gave no answer within ${OSASCRIPT_TIMEOUT_MS / 1000}s`;
  return "cmd" in err ? `osascript failed with exit code ${String(err.code)}` : messageOf(err);
};

const inNewWindow = ({ x, y, width, height }: ItermBounds): Placement => ({
  script: OPEN_WINDOW,
  args: [x, y, x + width, y + height].map(edge => String(Math.round(edge))),
});

const inWindow = (windowId: string): Placement => ({ script: OPEN_TAB, args: [windowId] });

const beside = (uuid: string, split: ItermSplitNode["split"]): Placement => ({ script: SPLIT_PANE[split], args: [uuid] });

const panesOf = (node: ItermLayoutNode): ItermPaneNode[] => ("pane" in node ? [node] : node.children.flatMap(panesOf));

/** Only the plan's id is read here: its cwd, args and title stay in the plan file the launcher reads. */
const commandFor = (job: Job, pane: string): string => {
  const plan = job.plans.get(pane);
  if (plan === undefined) throw new Error("no launch plan was given for this pane");
  return paneCommand(job.launcher, plan.agentId);
};

/** Opens one pane and records what became of it. Resolves with its window's id, or undefined when it is not known to be open. */
async function openPane(job: Job, { pane, profileName }: ItermPaneNode, at: Placement): Promise<string | undefined> {
  const { result, run } = job;
  let command: string;
  try {
    command = commandFor(job, pane);
  } catch (err) {
    result.failed.push({ pane, reason: messageOf(err) });
    return undefined;
  }
  let answer: string;
  try {
    answer = await run(at.script, [command, profileName ?? "", ...at.args]);
  } catch (err) {
    // A runner that throws was killed or cut off, which says nothing about whether iTerm2 acted.
    result.unknown.push({ pane, reason: rejectionReason(err) });
    return undefined;
  }
  const [outcome, detail = "", windowId = ""] = answer.split(FIELD_SEPARATOR);
  if (outcome === OPENED && detail !== "") {
    result.opened.push({ from: pane, to: detail });
    return windowId;
  }
  const reason = unescapeField(detail) || answer || "iTerm2 gave no answer";
  (outcome === FAILED ? result.failed : result.unknown).push({ pane, reason });
  return undefined;
}

/** Opens the first pane under `node` that will open there, so one failure does not take its neighbours with it. */
async function openFirst(job: Job, node: ItermLayoutNode, at: Placement): Promise<string | undefined> {
  for (const pane of panesOf(node)) {
    if (job.tried.has(pane.pane)) continue;
    job.tried.add(pane.pane);
    const windowId = await openPane(job, pane, at);
    if (windowId !== undefined) return windowId;
  }
  return undefined;
}

const openIn = (job: Job, node: ItermLayoutNode): string | undefined => {
  const panes = new Set(panesOf(node).map(({ pane }) => pane));
  return job.result.opened.find(({ from }) => panes.has(from))?.to;
};

/**
 * Splits the one pane already open under `node` into the rest. Each child gets
 * its first pane before any child is split further, or a nested split would
 * divide only part of its neighbour.
 */
async function fill(job: Job, node: ItermLayoutNode): Promise<void> {
  if ("pane" in node) return;
  let last = openIn(job, node);
  if (last === undefined) return;
  for (const child of node.children) {
    if (openIn(job, child) === undefined) await openFirst(job, child, beside(last, node.split));
    last = openIn(job, child) ?? last;
  }
  for (const child of node.children) await fill(job, child);
}

async function openWindow(job: Job, { bounds, tabs }: SavedItermWindow): Promise<void> {
  let windowId: string | undefined;
  for (const { root } of tabs) {
    const opened = await openFirst(job, root, windowId === undefined ? inNewWindow(bounds) : inWindow(windowId));
    windowId ??= opened;
    await fill(job, root);
  }
  const selected = tabs.find(tab => tab.selected);
  const shown = selected && openIn(job, selected.root);
  // Which tab shows is cosmetic, so a failure here is not worth a report.
  if (shown !== undefined) await job.run(SHOW_TAB, [shown]).catch(() => undefined);
}

const refuseRepeats = ({ windows }: SavedItermLayout): void => {
  const panes = windows.flatMap(({ tabs }) => tabs.flatMap(({ root }) => panesOf(root))).map(({ pane }) => pane);
  const repeated = panes.find((pane, i) => panes.indexOf(pane) !== i);
  if (repeated !== undefined) throw new Error(`the layout lists pane ${repeated} more than once`);
};

/**
 * Opens a saved layout in new windows, running the launcher in each pane. The
 * host writes every plan to disk first, as for any other surface.
 *
 * Nothing already open is closed, moved or typed into. Throws `SurfaceRefused`,
 * with nothing opened, when iTerm2 cannot be asked; after that each pane's
 * failure is in the result and the rest still open.
 */
export async function openItermLayout(
  layout: SavedItermLayout,
  plans: ReadonlyMap<string, LaunchPlan>,
  launcher: Launcher,
  options: ItermAccess = {},
): Promise<OpenedItermLayout> {
  const run = options.runAppleScript ?? osascript;
  refuseRepeats(layout);
  await requireIterm(options, run);
  const job: Job = { plans, launcher, run, tried: new Set(), result: { opened: [], failed: [], unknown: [] } };
  for (const window of layout.windows) await openWindow(job, window);
  return job.result;
}
