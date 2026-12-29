import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { silentLogger, type DaemonHandle } from "@titan-design/daemon";
import { readSpool } from "@titan-design/owner-queue/spool";
import { resolveConfig, type ConsoleConfig } from "./config.js";
import { startConsoleDaemon } from "./daemon.js";
import { fileDeposit } from "./inbox.js";
import { closedPort } from "./test-support.js";

let root: string;
let config: ConsoleConfig;
let handle: DaemonHandle;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "console-by-rec-"));
  const upstream = await closedPort();
  config = { ...resolveConfig({ TITAN_CONSOLE_STATE: path.join(root, "state") }, root), port: 0, activeWorkPort: upstream, agentChatPort: upstream, factoryPort: upstream };
  handle = await startConsoleDaemon({ config, logger: silentLogger });
});

afterEach(async () => {
  await handle.close();
  await rm(root, { recursive: true, force: true });
});

const file = (byRec: unknown): Promise<string> =>
  fileDeposit(handle.port, JSON.stringify({ depositId: "ask-1", asker: "seat-a", kind: "decide", door: "two-way", summary: "Which heading?", context: "", byRec }));

const filed = async (): Promise<unknown[]> => (await readSpool(config.inboxDir)).items.map((item) => item.byRec);

describe("a by-recommendation declaration through titan-console inbox file", () => {
  it("is carried on the filed item", async () => {
    const byRec = { topic: "wording", spend: false, guarded: false };

    await file(byRec);

    expect(await filed()).toEqual([byRec]);
  });

  it("is refused with a field left out, and files nothing", async () => {
    await expect(file({ topic: "wording", spend: false })).rejects.toThrow(/HTTP 400/);

    expect(await filed()).toEqual([]);
  });
});
