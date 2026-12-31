import { formatAge } from "../../text.js";
import type { PanelSession } from "../contract.js";
import type { PanelEntry, PanelView } from "../view-model.js";

type PanelAction = "jump" | "fork";
export type ActionTarget = Pick<PanelSession, "configDir" | "sessionId" | "name">;
export type OnAction = (action: PanelAction, target: ActionTarget) => void;

interface DrawContext {
  now: number;
  onAction: OnAction;
}

const STATUS_LABELS: Record<PanelEntry["status"], string> = {
  "needs-you": "Needs you",
  error: "Error",
  "unseen-done": "Done, not seen",
  unknown: "Unknown",
  working: "Working",
  done: "Done",
  idle: "Idle",
};

const PANE_FACTS: Record<PanelSession["pane"], string> = { open: "", none: "no iTerm2 pane", unknown: "pane unknown" };

const SVG = "http://www.w3.org/2000/svg";

/** Names, notes and tags come from other programs, so every string enters the page as text. */
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className !== "") made.className = className;
  made.append(...children);
  return made;
}

/** No seconds: they would redraw the list, and repeat the status line, on every poll. */
export const ageSince = (then: number, now: number): string => (now - then < 60_000 ? "<1m" : formatAge(now - then));

const fact = (className: string, text: string): HTMLElement[] => (text === "" ? [] : [element("span", className, text)]);

/** An SVG fill, because the page's content security policy refuses inline styles. */
function swatch(colour: string | null): Element[] {
  if (colour === null) return [];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "swatch");
  svg.setAttribute("viewBox", "0 0 8 8");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS(SVG, "circle");
  for (const [name, value] of Object.entries({ cx: "4", cy: "4", r: "4", fill: colour })) circle.setAttribute(name, value);
  svg.append(circle);
  return [svg];
}

export const nameOf = (name: string | null): string => name ?? "unnamed session";

const titleOf = ({ name, marks }: Pick<PanelSession, "name" | "marks">): string => `${marks.starred ? "★ " : ""}${nameOf(name)}`;

function actionButton(action: PanelAction, label: string, className: string, entry: PanelEntry, { onAction }: DrawContext): HTMLButtonElement {
  const button = element("button", className, label);
  button.type = "button";
  button.dataset.key = `${entry.key} ${className}`;
  button.disabled = action === "jump" && entry.session.pane === "none";
  button.addEventListener("click", () => onAction(action, entry.session));
  return button;
}

function menu(entry: PanelEntry, context: DrawContext): HTMLElement {
  const summary = element("summary", "", "⋯");
  summary.dataset.key = `${entry.key} menu`;
  summary.setAttribute("aria-label", `Actions for ${nameOf(entry.session.name)}`);
  const actions = element(
    "div",
    "actions",
    actionButton("jump", "Jump to its pane", "menu-jump", entry, context),
    actionButton("fork", "Fork into a new tab", "menu-fork", entry, context),
  );
  return element("details", "menu", summary, actions);
}

function markFacts({ note, tags }: PanelSession["marks"]): HTMLElement[] {
  return [...tags.flatMap((tag) => fact("tag", `#${tag}`)), ...fact("note", note)];
}

function entryItem(entry: PanelEntry, context: DrawContext): HTMLLIElement {
  const { session, status, badge, forks } = entry;
  const name = actionButton("jump", titleOf(session), "name", entry, context);
  name.title = [nameOf(session.name), session.cwd ?? ""].join("\n").trim();
  const age = session.since === null ? "" : ageSince(session.since, context.now);
  const top = element("div", "top", ...swatch(session.marks.colour), name, ...fact("age", age), menu(entry, context));
  const facts = element(
    "div",
    "facts",
    element("span", "status", STATUS_LABELS[status]),
    ...fact("badge", badge),
    ...fact("pane", PANE_FACTS[session.pane]),
    ...markFacts(session.marks),
  );
  const item = element("li", "session", element("div", "card", top, facts));
  item.dataset.status = status;
  if (forks.length > 0) item.append(entryList(forks, "forks", context));
  return item;
}

function entryList(entries: readonly PanelEntry[], className: string, context: DrawContext): HTMLUListElement {
  return element("ul", className, ...entries.map((entry) => entryItem(entry, context)));
}

const isStatus = (label: string): label is PanelEntry["status"] => Object.hasOwn(STATUS_LABELS, label);

function groupHeading(label: string | null, groupBy: "project" | "status"): string {
  if (label === null) return "No project";
  return groupBy === "status" && isStatus(label) ? STATUS_LABELS[label] : label;
}

export function drawGroups(view: PanelView, groupBy: "project" | "status", context: DrawContext): HTMLElement[] {
  return view.groups.map(({ label, entries }) =>
    element("section", "group", element("h2", "", groupHeading(label, groupBy)), entryList(entries, "entries", context)),
  );
}

export function drawClosed({ closed }: PanelView, now: number): HTMLElement[] {
  const items = closed.map(({ session, group, resumeCommand }) => {
    const top = element("div", "top", ...swatch(session.marks.colour), element("span", "name", titleOf(session)), ...fact("age", ageSince(session.closedAt, now)));
    const facts = element("div", "facts", ...fact("project", group ?? ""), ...markFacts(session.marks));
    const command = resumeCommand === null ? [] : [element("code", "resume", resumeCommand)];
    return element("li", "session", element("div", "card", top, facts, ...command));
  });
  return items.length === 0 ? [] : [element("ul", "entries", ...items)];
}
