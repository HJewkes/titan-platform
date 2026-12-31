import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeMac, finishedTurn, SESSION_A } from "../fixture.js";
import { startPanelListener } from "./listener.js";
import type { SnapshotService } from "./snapshot-service.js";

const JSON_TYPE = { "content-type": "application/json" };

let mac: FakeMac;
let stops: (() => Promise<unknown>)[];

beforeEach(() => {
  mac = new FakeMac();
  stops = [];
  mkdirSync(join(mac.home, "panel"));
  for (const file of ["index.html", "panel.css", "panel.js"]) writeFileSync(join(mac.home, "panel", file), `example ${file}`);
});

afterEach(async () => {
  for (const stop of stops) await stop();
  mac.remove();
});

const urlFile = (): string => join(mac.dataDir, "panel.url");
const savedUrl = (): string => (existsSync(urlFile()) ? readFileSync(urlFile(), "utf8").trim() : "");

/** Runs the real command until `stop`, which gives what it printed. */
async function openPanel() {
  const before = savedUrl();
  let signal = (): void => undefined;
  mac.stopSignal = new Promise((resolve) => (signal = resolve));
  const run = mac.run("panel");
  const stop = () => (signal(), run);
  stops.push(stop);
  const url = await vi.waitFor(() => {
    expect(savedUrl()).not.toBe(before);
    return savedUrl();
  });
  return { url, stop, token: new URL(url).pathname.slice(1, -1), origin: new URL(url).origin };
}

interface Sent {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** `fetch` will not send a chosen Host, so this uses a plain request. */
function ask(url: string, { method = "GET", headers = {}, body }: Sent = {}): Promise<{ status?: number; text: string; headers: object }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, headers, agent: false }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: response.statusCode, text, headers: response.headers }));
    });
    sent.on("error", reject).end(body);
  });
}

const target = () => JSON.stringify({ configDir: mac.configDir, sessionId: SESSION_A });
const jump = (url: string, headers: Record<string, string>, body = target()) =>
  ask(`${url}jump`, { method: "POST", headers: { ...JSON_TYPE, ...headers }, body });
const focused = (): boolean => mac.scripts.some((script) => script.includes("@@focused@@"));

function showSession(): void {
  mac.start({ name: "example-one" });
  mac.panes.set("PANE-1", "ttys101");
}

describe("panel requests", () => {
  it("serves the page, its two files and the state, and nothing else", async () => {
    showSession();
    const { url } = await openPanel();

    const page = await ask(url);
    expect(page).toMatchObject({ status: 200, text: "example index.html", headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
    expect(page.headers).toHaveProperty("content-security-policy", expect.stringMatching(/^default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self';/));
    expect(await ask(`${url}panel.css`)).toMatchObject({ status: 200, text: "example panel.css" });
    expect(await ask(`${url}panel.js`)).toMatchObject({ status: 200, text: "example panel.js" });
    expect(JSON.parse((await ask(`${url}state`)).text).sessions).toMatchObject([{ sessionId: SESSION_A }]);
    expect((await ask(`${url}..%2ftitan.mjs`)).status).toBe(404);
  });

  it("jumps and forks for the panel's own page", async () => {
    showSession();
    mac.start({ cwd: mac.home });
    mac.writeTranscript(SESSION_A, finishedTurn);
    const { url, origin } = await openPanel();

    expect((await jump(url, { origin })).status).toBe(204);
    expect(focused()).toBe(true);
    expect((await ask(`${url}fork`, { method: "POST", headers: { ...JSON_TYPE, origin }, body: target() })).status).toBe(204);
    expect(mac.opened.map(({ plan }) => plan.args)).toEqual([["--resume", SESSION_A, "--fork-session"]]);
  });

  it("a jump request from a foreign origin is refused", async () => {
    showSession();
    const { url } = await openPanel();

    for (const origin of ["http://panel.example", "null", "http://127.0.0.1:1"]) expect((await jump(url, { origin })).status).toBe(403);
    expect((await ask(`${url}state`, { headers: { origin: "http://panel.example" } })).status).toBe(403);
    expect(focused()).toBe(false);
  });

  it("a jump request with no origin is refused", async () => {
    showSession();
    const { url } = await openPanel();

    expect((await jump(url, {})).status).toBe(403);
    expect((await jump(url, { "x-titan-client": "example" })).status).toBe(403);
    expect(focused()).toBe(false);
  });

  it("a request with a foreign host is refused, reads included", async () => {
    showSession();
    const { url, origin } = await openPanel();

    for (const host of ["panel.example", "127.0.0.1", `panel.example:${new URL(url).port}`]) {
      for (const path of ["", "panel.js", "state"]) expect((await ask(url + path, { headers: { host } })).status).toBe(403);
      expect((await jump(url, { host, origin })).status).toBe(403);
    }
    expect(focused()).toBe(false);
  });

  it("a wrong or missing token gets the same 404 as an unknown path", async () => {
    const { url, origin, token } = await openPanel();
    const answer = async (at: string, sent?: Sent) => {
      const { status, text, headers } = await ask(at, sent);
      return { status, text, headers: { ...headers, date: "" } };
    };

    const unknown = await answer(`${url}example`);

    expect(unknown.status).toBe(404);
    for (const path of ["/", "/state", "//state", `/${token}`, `/${token.slice(1)}/state`, `/${"0".repeat(32)}/state`]) expect(await answer(origin + path)).toEqual(unknown);
    const post = { method: "POST", headers: { ...JSON_TYPE, origin } };
    expect(await answer(`${origin}/${"0".repeat(32)}/jump`, post)).toEqual(await answer(`${url}example`, post));
  });

  it("a body over the limit is refused before it is parsed", async () => {
    showSession();
    const { url, origin } = await openPanel();

    // Valid JSON for a valid jump, so only its size can be what refuses it.
    expect((await jump(url, { origin }, target() + " ".repeat(4_096))).status).toBe(413);
    expect((await jump(url, { origin }, "{")).status).toBe(400);
    expect(await unfinishedPost(url, origin)).toMatch(/^HTTP\/1\.1 413 /);
    expect(focused()).toBe(false);
  });
});

/** Declares no length and never ends its body, so an answer proves the limit is applied while it streams. */
function unfinishedPost(url: string, origin: string): Promise<string> {
  const { port, host, pathname } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1", () => {
      socket.write(`POST ${pathname}jump HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
      socket.write(`1001\r\n${"x".repeat(0x1001)}\r\n`);
    });
    socket.once("data", (data) => {
      socket.destroy();
      resolve(String(data));
    });
    socket.once("error", reject);
  });
}

describe("what the panel gives away", () => {
  it("neither output nor an error response contains the token", async () => {
    const { url, origin, token, stop } = await openPanel();
    writeFileSync(mac.pidFile(102), "{");

    const refused = [
      await jump(url, { origin }),
      await jump(url, {}),
      await jump(url, { origin }, "{"),
      await jump(url, { origin }, "x".repeat(5_000)),
      await ask(`${url}example`),
      await ask(`${url}state`, { headers: { host: "panel.example" } }),
    ];
    const { code, out, err } = await stop();

    expect(refused.map(({ status }) => status)).toEqual([500, 403, 400, 413, 404, 403]);
    expect(JSON.stringify(refused)).not.toContain(token);
    expect(code).toBe(0);
    expect(out).toContain(urlFile());
    expect(err).toContain("titan sessions: panel: ");
    expect(out + err).not.toContain(token);
  });

  it("an internal error reaches the client without its message", async () => {
    const broken = async (): Promise<never> => {
      throw new Error("example secret detail");
    };
    const errors: unknown[] = [];
    const service: Pick<SnapshotService, "read" | "jump" | "fork"> = { read: broken, jump: broken, fork: broken };
    const { url, close } = await startPanelListener({ service, assets: new Map(), onError: (error) => errors.push(error) });
    stops.push(close);

    const answers = [await ask(`${url}state`), await jump(url, { origin: new URL(url).origin })];

    for (const { status, text } of answers) expect({ status, text }).toEqual({ status: 500, text: '{"error":"Something went wrong"}' });
    expect(errors).toHaveLength(2);
  });

  it("a refused action says why", async () => {
    const { url, origin } = await openPanel();

    expect(await jump(url, { origin })).toMatchObject({ status: 409, text: '{"error":"that session is no longer running"}' });
  });
});

describe("panel address file", () => {
  it("listens on loopback under a 128-bit token, in a file only the owner can read, until it stops", async () => {
    const { url, stop } = await openPanel();

    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/);
    expect(statSync(urlFile()).mode & 0o777).toBe(0o600);
    await stop();
    expect(existsSync(urlFile())).toBe(false);
    // Usually refused. Once the port is free another socket can take it and drop the connection, which reads as a
    // reset. Either way nothing answered, and a listener still open would answer.
    await expect(ask(url)).rejects.toThrow(/ECONNREFUSED|ECONNRESET/);
  });

  it("a second panel replaces the file, and the first leaves it there when it stops", async () => {
    const first = await openPanel();
    const second = await openPanel();

    await first.stop();
    expect(savedUrl()).toBe(second.url);
    await second.stop();
    expect(existsSync(urlFile())).toBe(false);
  });

  it("two open panels show the same marks", async () => {
    showSession();
    const [first, second] = [await openPanel(), await openPanel()];
    await mac.run("mark", SESSION_A, "--group", "example-group", "--star");

    const marks = await Promise.all([first, second].map(async ({ url }) => JSON.parse((await ask(`${url}state`)).text).sessions[0].marks));

    expect(marks[0]).toMatchObject({ group: "example-group", starred: true });
    expect(marks[1]).toEqual(marks[0]);
  });

  it("off macOS it exits 2 and writes nothing", async () => {
    mac.platform = "linux";

    expect((await mac.run("panel")).code).toBe(2);
    expect(existsSync(mac.dataDir)).toBe(false);
  });
});
