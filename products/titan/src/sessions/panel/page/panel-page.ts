import { panelStateSchema, type PanelState } from "../contract.js";
import { panelView, type PanelOptions } from "../view-model.js";
import { ageSince, drawClosed, drawGroups, nameOf, type ActionTarget, type OnAction } from "./draw.js";

const POLL_MS = 1000;
/** Past this a read counts as failed, so a hung request cannot leave an old list looking current. */
const REQUEST_TIMEOUT_MS = 10_000;

function part<T extends HTMLElement>(id: string, type: new () => T): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`The page has no #${id}`);
  return found;
}

const pageParts = () => ({
  controls: part("controls", HTMLFormElement),
  filter: part("filter", HTMLInputElement),
  groupBy: part("group-by", HTMLSelectElement),
  sort: part("sort", HTMLSelectElement),
  freshness: part("freshness", HTMLElement),
  notice: part("notice", HTMLElement),
  sessions: part("sessions", HTMLElement),
  closed: part("closed", HTMLDetailsElement),
  closedCount: part("closed-count", HTMLElement),
  closedList: part("closed-list", HTMLElement),
});

/** Leaves a live region alone when its text is the same, so a screen reader does not repeat it. */
function setText(target: HTMLElement, text: string): void {
  if (target.textContent !== text) target.textContent = text;
}

/** Replaces the content only when it differs, and gives focus back to the control that had it. */
function redraw(target: HTMLElement, content: readonly HTMLElement[]): void {
  const current = [...target.children];
  if (current.length === content.length && content.every((node, at) => node.isEqualNode(current[at] ?? null))) return;
  const focused = document.activeElement instanceof HTMLElement && target.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  target.replaceChildren(...content);
  if (focused === undefined) return;
  [...target.querySelectorAll<HTMLElement>("[data-key]")].find(({ dataset }) => dataset.key === focused)?.focus({ preventScroll: true });
}

/** Relative on purpose: the page is served under a path it must not read or repeat. */
async function send(path: "state" | "jump" | "fork", body?: object): Promise<Response> {
  const post = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(path, { ...(body === undefined ? {} : post), cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${path} was refused`);
  return response;
}

class PanelPage {
  private readonly parts = pageParts();
  private state: PanelState | undefined;
  private failing = false;
  private reading = false;
  private acting = false;
  private pressing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  start(): void {
    const { controls, sessions } = this.parts;
    controls.addEventListener("submit", (event) => event.preventDefault());
    controls.addEventListener("input", () => this.drawAfterControl());
    sessions.addEventListener("toggle", () => this.draw(), { capture: true });
    // A redraw between press and release would swallow the click. A press that opens the context
    // menu (right button, or ctrl-click on a Mac) may never be released to the page, so it holds nothing.
    sessions.addEventListener("pointerdown", ({ button, ctrlKey }) => {
      if (button === 0 && !ctrlKey) this.pressing = true;
    });
    for (const ended of ["pointerup", "pointercancel"]) document.addEventListener(ended, () => (this.pressing = false));
    for (const moved of ["click", "focusin"]) document.addEventListener(moved, ({ target }) => this.closeMenus(target));
    document.addEventListener("keydown", ({ key }) => key === "Escape" && this.dismissMenu());
    document.addEventListener("visibilitychange", () => void this.poll());
    void this.poll();
  }

  private openMenus(): HTMLDetailsElement[] {
    return [...this.parts.sessions.querySelectorAll<HTMLDetailsElement>("details.menu[open]")];
  }

  private closeMenus(keep: EventTarget | null = null): void {
    for (const menu of this.openMenus()) if (!(keep instanceof Node && menu.contains(keep))) menu.open = false;
  }

  private dismissMenu(): void {
    const [menu] = this.openMenus();
    this.closeMenus();
    menu?.querySelector("summary")?.focus();
  }

  private drawAfterControl(): void {
    this.closeMenus();
    this.draw();
  }

  private async poll(): Promise<void> {
    clearTimeout(this.timer);
    if (document.hidden || this.reading) return;
    this.reading = true;
    try {
      this.state = panelStateSchema.parse(await (await send("state")).json());
      this.failing = false;
    } catch {
      this.failing = true;
    }
    this.reading = false;
    this.draw();
    this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  private freshness(now: number): string {
    const { state, failing } = this;
    if (state === undefined) return failing ? "Cannot read the sessions. Trying again." : "Reading the sessions.";
    const age = `Last read ${ageSince(state.readAt, now)} ago.`;
    if (failing) return `Stale: cannot reach titan. ${age}`;
    return state.problem === undefined ? "" : `Stale: ${state.problem} ${age}`;
  }

  private draw(): void {
    const { parts, state } = this;
    const now = Date.now();
    setText(parts.freshness, this.freshness(now));
    if (state === undefined || this.pressing || this.openMenus().length > 0) return;
    const options = this.options();
    const view = panelView(state, options);
    const groups = drawGroups(view, options.groupBy, { now, onAction: this.act });
    redraw(parts.sessions, groups.length > 0 ? groups : [this.emptyMessage(state)]);
    setText(parts.closedCount, `(${view.closed.length})`);
    parts.closed.hidden = state.closed.length === 0;
    redraw(parts.closedList, drawClosed(view, now));
  }

  private options(): PanelOptions {
    const { filter, groupBy, sort } = this.parts;
    return { filter: filter.value, groupBy: groupBy.value === "status" ? "status" : "project", sort: sort.value === "manual" ? "manual" : "urgency" };
  }

  private emptyMessage({ sessions }: PanelState): HTMLElement {
    const message = document.createElement("p");
    message.textContent = sessions.length === 0 ? "No Claude sessions are running." : "No running session matches the filter.";
    return message;
  }

  /** One at a time, so a double click cannot fork twice. */
  private readonly act: OnAction = (action, target) => {
    if (this.acting) return;
    this.acting = true;
    this.closeMenus();
    void this.request(action, target).finally(() => (this.acting = false));
  };

  private async request(action: Parameters<OnAction>[0], { configDir, sessionId, name }: ActionTarget): Promise<void> {
    setText(this.parts.notice, "");
    try {
      await send(action, { configDir, sessionId });
    } catch {
      const failed = action === "jump" ? `Could not jump to ${nameOf(name)}.` : `No clear answer on forking ${nameOf(name)}. Look in iTerm2 before trying again.`;
      setText(this.parts.notice, failed);
    }
    await this.poll();
  }
}

export function startPanel(): void {
  new PanelPage().start();
}
