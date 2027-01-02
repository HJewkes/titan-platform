import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentLogger, type DaemonHandle } from "@titan-design/daemon";
import { resolveConfig, type ConsoleConfig } from "../config.js";
import { startConsoleDaemon } from "../daemon.js";
import { item } from "../inbox-view.test-helpers.js";
import { closedPort, send, startFakeBroker, startFakeDaemon, type FakeBroker, type FakeDaemon } from "../test-support.js";
import { createSources } from "../upstreams.js";
import { readPushItems } from "./items.js";

const TOKEN = "synthetic-token";
const PROMPT = item("chat:msg-1", { sources: [{ system: "agent-chat", ref: "msg-1" }], kind: "approve", door: "one-way" });
const QUEUE_ROW = { msgId: "msg-1", kind: "approval_request", from: "example-agent", text: "synthetic", at: 1_000, meta: { source: "hook", tool_name: "Bash" } };

let dir: string;
let factory: FakeDaemon;
let broker: FakeBroker;
let handle: DaemonHandle | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-push-daemon-"));
  await writeFile(path.join(dir, "ui.token"), TOKEN, { mode: 0o600 });
  factory = await startFakeDaemon({ ok: true }, (command) => (command === "needs.list" ? { items: [PROMPT], gaps: [] } : []));
  broker = await startFakeBroker({ token: TOKEN, sessions: [], items: [], queue: [QUEUE_ROW] });
});

afterEach(async () => {
  await handle?.close();
  handle = undefined;
  await Promise.all([factory.close(), broker.close()]);
  await rm(dir, { recursive: true, force: true });
});

async function config(env: Record<string, string> = {}): Promise<ConsoleConfig> {
  const ports = { TITAN_CONSOLE_PORT: "0", TITAN_CONSOLE_STORY_PORT: "0", TITAN_CONSOLE_FACTORY_PORT: String(factory.port), TITAN_CONSOLE_AGENT_CHAT_PORT: String(broker.port) };
  return resolveConfig({ ...ports, TITAN_CONSOLE_ACTIVE_WORK_PORT: String(await closedPort()), TITAN_CONSOLE_STATE: path.join(dir, "state"), TITAN_CONSOLE_AGENT_CHAT_TOKEN: path.join(dir, "ui.token"), ...env }, dir);
}

/** No factory answers here: its kept-alive sockets would hold the fake's close open for seconds. */
async function pushStatus(env: Record<string, string> = {}): Promise<unknown> {
  const quiet = { TITAN_CONSOLE_FACTORY_PORT: String(await closedPort()) };
  handle = await startConsoleDaemon({ config: await config({ ...quiet, ...env }), logger: silentLogger });
  const headers = { host: `127.0.0.1:${handle.port}`, "content-type": "application/json", "x-titan-client": "test" };
  return JSON.parse((await send("127.0.0.1", handle.port, "POST", "/rpc/push.status", headers, "{}")).body);
}

describe("push in the console daemon", () => {
  it("is off when TITAN_CONSOLE_PUSH is unset", async () => {
    expect(await pushStatus()).toMatchObject({ ok: true, data: { mode: "off" } });
  });

  it("serves the shadow service's state when set to shadow", async () => {
    expect(await pushStatus({ TITAN_CONSOLE_PUSH: "shadow" })).toMatchObject({ ok: true, data: { mode: "shadow", phones: 0, recent: [] } });
  });

  it("reads a background prompt from the live inbox and the broker's row", async () => {
    const read = await readPushItems(createSources(await config(), silentLogger));

    const keys = [`agent-chat:${QUEUE_ROW.msgId}`];
    const asks = [{ keys, kind: "prompt", openedAt: QUEUE_ROW.at }];
    expect(read).toEqual({ items: [{ keys, kind: "prompt", openedAt: Date.parse(PROMPT.openedAt), asks }], open: new Set(keys), gaps: 0 });
  });

  it("counts a factory that does not answer as a gap", async () => {
    const read = await readPushItems(createSources(await config({ TITAN_CONSOLE_FACTORY_PORT: String(await closedPort()) }), silentLogger));

    expect(read.gaps).toBeGreaterThan(0);
  });
});
