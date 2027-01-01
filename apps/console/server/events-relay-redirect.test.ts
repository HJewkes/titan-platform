import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "@titan-design/daemon";
import { resolveConfig } from "./config.js";
import { relayUpstreams, startEventsRelay, type EventsRelay } from "./events-relay.js";

const TOKEN = "synthetic-token";

let dir: string;
let relay: EventsRelay | undefined;
const servers: Server[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-relay-redirect-"));
});

afterEach(async () => {
  await relay?.close();
  relay = undefined;
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function listen(handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server bound no TCP port");
  return address.port;
}

describe("the events relay's agent-chat dial", () => {
  it("does not follow a redirect, so the broker token never reaches a second server", async () => {
    const dials: IncomingHttpHeaders[] = [];
    const redirected: IncomingHttpHeaders[] = [];
    const targetPort = await listen((req, res) => {
      redirected.push(req.headers);
      res.writeHead(404).end();
    });
    const brokerPort = await listen((req, res) => {
      dials.push(req.headers);
      res.writeHead(307, { location: `http://127.0.0.1:${targetPort}${req.url}` }).end();
    });
    const tokenPath = path.join(dir, "ui.token");
    await writeFile(tokenPath, TOKEN);
    await chmod(tokenPath, 0o600);
    const config = resolveConfig({ TITAN_CONSOLE_AGENT_CHAT_PORT: String(brokerPort), TITAN_CONSOLE_AGENT_CHAT_TOKEN: tokenPath }, dir);
    const upstreams = relayUpstreams(config).filter((upstream) => upstream.source === "agent-chat");
    const warn = vi.fn();

    // The long backoff keeps the relay to one dial.
    relay = startEventsRelay({ hub: { broadcast: () => undefined }, upstreams, logger: { ...silentLogger, warn }, timing: { baseDelayMs: 60_000, maxDelayMs: 60_000 } });
    // The relay warns once the dial has settled, by which time a followed redirect has already arrived.
    await vi.waitFor(() => expect(warn).toHaveBeenCalled(), { timeout: 5000 });

    expect(dials.map((headers) => headers["x-agent-chat-token"])).toEqual([TOKEN]);
    expect(redirected).toEqual([]);
  });
});
