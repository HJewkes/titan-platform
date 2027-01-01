// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelClosed, PanelSession, PanelState } from "../contract.js";
import { startPanel } from "./panel-page.js";

const html = readFileSync("products/titan/src/sessions/panel/page/index.html", "utf8");
const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const MARKS = { group: null, order: null, starred: false, colour: null, note: "", tags: [] };

type Fields = Omit<Partial<PanelSession>, "marks"> & { marks?: Partial<PanelSession["marks"]> };

const idOf = (name: string): string => `${name.charCodeAt(0).toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`;

function session(name: string, { marks, ...fields }: Fields = {}): PanelSession {
  return {
    configDir: "/example/account", sessionId: idOf(name), pid: name.charCodeAt(0), name, cwd: "/example/project", repo: "example",
    state: "idle", background: { agents: 0, shells: 0, loops: 0 }, since: NOW - 300_000, restedAt: null, lookedAt: null,
    predecessors: [], pane: "open", marks: { ...MARKS, ...marks }, ...fields,
  };
}

const closed = (name: string): PanelClosed => ({
  configDir: "/example/account", sessionId: idOf(name), name, cwd: "/example/project", repo: "example", marks: MARKS, closedAt: NOW - 7_200_000,
});

/** Stands in for the listener: answers with `state` until told to fail. */
class FakeServer {
  state: PanelState = { sessions: [], closed: [], readAt: NOW };
  refuses: string[] = [];
  readonly requests: { path: string; init: RequestInit }[] = [];

  readonly fetch = async (path: string, init: RequestInit): Promise<Response> => {
    this.requests.push({ path, init });
    if (this.refuses.includes(path)) return new Response("internal detail", { status: 500 });
    return path === "state" ? Response.json(this.state) : new Response(null, { status: 204 });
  };

  show(...sessions: PanelSession[]): void {
    this.state = { ...this.state, sessions, readAt: Date.now() };
  }

  count(path: string): number {
    return this.requests.filter((request) => request.path === path).length;
  }
}

let server: FakeServer;
let hidden: boolean;
let listeners: AbortController;

const nextPoll = () => vi.advanceTimersByTimeAsync(1000);

async function open(...sessions: PanelSession[]): Promise<void> {
  server.show(...sessions);
  startPanel();
  await vi.advanceTimersByTimeAsync(0);
}

function get(selector: string): HTMLElement {
  const found = document.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing matches ${selector}`);
  return found;
}

const textOf = (selector: string): string => get(selector).textContent;
const names = (): (string | null)[] => [...document.querySelectorAll("#sessions .name")].map((name) => name.textContent);

async function choose(selector: string, value: string): Promise<void> {
  const control = get(selector);
  if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) control.value = value;
  control.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
}

async function click(selector: string): Promise<void> {
  get(selector).click();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  server = new FakeServer();
  hidden = false;
  listeners = new AbortController();
  vi.stubGlobal("fetch", server.fetch);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  // The page listens on the document for as long as it is open, which here is one test.
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject) =>
    listen(type, listener, { signal: listeners.signal }),
  );
  document.body.replaceChildren(...new DOMParser().parseFromString(html, "text/html").body.children);
});

afterEach(() => {
  listeners.abort();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the list", () => {
  it("a session name holding markup is shown as text", async () => {
    const markup = `<img src="x" onerror="alert(1)"><b>bold</b>`;
    server.state.closed = [{ ...closed("z"), name: markup }];

    await open(session("a", { name: markup, marks: { group: markup, note: markup, tags: [markup] } }));

    expect(names()).toEqual([markup]);
    expect(textOf("#sessions h2")).toBe(markup);
    expect(textOf("#closed-list .name")).toBe(markup);
    expect(document.querySelectorAll("img, b")).toHaveLength(0);
  });

  it("shows status, badge, marks and age", async () => {
    const marks = { starred: true, colour: "#aabbcc", note: "a note", tags: ["demo"] };
    await open(session("a", { state: "done", background: { agents: 2, shells: 0, loops: 0 }, marks }));

    expect(names()).toEqual(["★ a"]);
    expect(textOf(".facts")).toBe("Done, not seen2 agents#demoa note");
    expect(textOf(".age")).toBe("5m");
    expect(document.querySelector(".swatch circle")?.getAttribute("fill")).toBe("#aabbcc");
  });

  it("draws a fork under the session it came from", async () => {
    await open(session("a"), session("b", { predecessors: [idOf("a")] }));

    expect(textOf(".session .forks .name")).toBe("b");
  });

  it("filters, groups and sorts by the controls", async () => {
    await open(session("a", { marks: { order: 1 } }), session("b", { state: "needs-you", marks: { order: 2, tags: ["demo"] } }));
    expect(names()).toEqual(["b", "a"]);

    await choose("#sort", "manual");
    expect(names()).toEqual(["a", "b"]);

    await choose("#group-by", "status");
    expect([...document.querySelectorAll("#sessions h2")].map((heading) => heading.textContent)).toEqual(["Needs you", "Idle"]);

    await choose("#filter", "#demo");
    expect(names()).toEqual(["b"]);

    await choose("#filter", "nothing like it");
    expect(textOf("#sessions")).toBe("No running session matches the filter.");
  });

  it("lists closed sessions with the command that reopens each", async () => {
    server.state.closed = [closed("z")];
    await open();

    expect(textOf("#closed-count")).toBe("(1)");
    expect(textOf("#closed-list .resume")).toBe(`titan sessions resume ${idOf("z")}`);
  });
});

describe("redrawing", () => {
  it("the list does not redraw while a menu is open", async () => {
    await open(session("a"));
    await click(".menu summary");
    const row = get(".session");
    server.show(session("a"), session("b"));

    await nextPoll();
    expect(server.count("state")).toBe(2);
    expect(get(".session")).toBe(row);
    expect(names()).toEqual(["a"]);

    await click("h1");
    expect(names()).toEqual(["a", "b"]);
  });

  it("the list does not redraw between a press and its release", async () => {
    await open(session("a"));
    get(".name").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    server.show(session("b"));

    await nextPoll();
    expect(names()).toEqual(["a"]);

    document.dispatchEvent(new Event("pointerup"));
    await nextPoll();
    expect(names()).toEqual(["b"]);
  });

  it.each([
    { press: "a right-click", init: { button: 2 } },
    { press: "a ctrl-click", init: { button: 0, ctrlKey: true } },
  ])("the list still redraws after $press that is never released", async ({ init }) => {
    await open(session("a"));
    get(".name").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, ...init }));
    server.show(session("b"));

    await nextPoll();

    expect(names()).toEqual(["b"]);
  });

  it("an unchanged list keeps its elements", async () => {
    await open(session("a"));
    const row = get(".session");

    await nextPoll();

    expect(server.count("state")).toBe(2);
    expect(get(".session")).toBe(row);
  });

  it("a redraw keeps the keyboard focus on the same session", async () => {
    await open(session("b"));
    get(".name").focus();
    server.show(session("a"), session("b"));

    await nextPoll();

    expect(names()).toEqual(["a", "b"]);
    expect(document.activeElement?.textContent).toBe("b");
  });

  it("Escape closes the menu and returns to its button", async () => {
    await open(session("a"));
    await click(".menu summary");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(get(".menu").hasAttribute("open")).toBe(false);
    expect(document.activeElement).toBe(get(".menu summary"));
  });
});

describe("reading", () => {
  it("a failed request keeps the last list and says it is stale", async () => {
    await open(session("a"));
    expect(textOf("#freshness")).toBe("");
    server.refuses = ["state"];

    await vi.advanceTimersByTimeAsync(180_000);
    expect(names()).toEqual(["a"]);
    expect(textOf("#freshness")).toBe("Stale: cannot reach titan. Last read 3m ago.");

    server.refuses = [];
    server.show(session("b"));
    await nextPoll();
    expect(names()).toEqual(["b"]);
    expect(textOf("#freshness")).toBe("");
  });

  it("an answer outside the contract counts as a failed request", async () => {
    await open(session("a"));
    server.state = { ...server.state, ...{ surprise: 1 } };

    await nextPoll();

    expect(names()).toEqual(["a"]);
    expect(textOf("#freshness")).toContain("Stale");
  });

  it("a problem the server reports is shown with the list's age", async () => {
    server.state.problem = "A pid file could not be read.";
    await open(session("a"));

    expect(textOf("#freshness")).toBe("Stale: A pid file could not be read. Last read <1m ago.");
  });

  it("nothing is read while the page is hidden", async () => {
    await open(session("a"));
    hidden = true;
    await vi.advanceTimersByTimeAsync(10_000);
    const whileHidden = server.count("state");
    expect(whileHidden).toBeLessThanOrEqual(2);

    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(server.count("state")).toBe(whileHidden + 1);
  });
});

describe("actions", () => {
  const sent = (path: string) => server.requests.filter((request) => request.path === path).map(({ init }) => init);

  it("jump sends only the config dir and session id", async () => {
    await open(session("a", { marks: { note: "a note" } }));

    await click(".name");

    const [request] = sent("jump");
    expect(sent("jump")).toHaveLength(1);
    expect(request?.method).toBe("POST");
    expect(JSON.parse(String(request?.body))).toEqual({ configDir: "/example/account", sessionId: idOf("a") });
  });

  it("two quick clicks on fork send one request", async () => {
    await open(session("a"));
    await click(".menu summary");

    const fork = get(".menu-fork");
    fork.click();
    fork.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(sent("fork").map(({ body }) => JSON.parse(String(body)))).toEqual([{ configDir: "/example/account", sessionId: idOf("a") }]);
    expect(get(".menu").hasAttribute("open")).toBe(false);
  });

  it("a failed fork is reported once and not sent again", async () => {
    server.refuses = ["fork"];
    await open(session("a"));
    await click(".menu summary");

    await click(".menu-fork");
    await nextPoll();

    expect(server.count("fork")).toBe(1);
    expect(textOf("#notice")).toBe("No clear answer on forking a. Look in iTerm2 before trying again.");
  });

  it("a session with no pane offers no jump", async () => {
    await open(session("a", { pane: "none" }));

    await click(".name");

    expect(server.count("jump")).toBe(0);
    expect(textOf(".facts")).toContain("no iTerm2 pane");
  });
});

describe("the static page", () => {
  const page = new DOMParser().parseFromString(html, "text/html");

  it("holds no inline script, style or event handler", () => {
    expect(page.querySelectorAll("style, script:not([src])")).toHaveLength(0);
    const attributes = [...page.querySelectorAll("*")].flatMap((node) => node.getAttributeNames());
    expect(attributes.filter((name) => name === "style" || name.startsWith("on"))).toEqual([]);
  });

  it("names its files by plain relative names", () => {
    const urls = [...page.querySelectorAll("[src], [href]")].map((node) => node.getAttribute("src") ?? node.getAttribute("href"));

    expect(urls).toEqual(["panel.css", "panel.js"]);
  });
});
