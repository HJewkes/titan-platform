import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consoleLogger } from "@titan-design/daemon";
import { addressStore } from "./addresses.js";
import { pushLog } from "./log.js";
import { createPushService } from "./service.js";
import { pushCommands } from "./status.js";

const TOKEN = "synthetic-token-9c1e";
const FIXED = "the push addresses file is malformed";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "console-push-addresses-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const file = (): string => path.join(dir, "addresses.json");

function service() {
  return createPushService({
    mode: "shadow",
    read: async () => ({ items: [], open: new Set<string>(), gaps: 0 }),
    log: pushLog(path.join(dir, "push.jsonl")),
    addresses: addressStore(file()),
    sender: { send: async () => ({ gone: [] }) },
    logger: consoleLogger,
  });
}

describe.each([
  ["broken JSON", TOKEN],
  ["JSON of the wrong shape", JSON.stringify({ [TOKEN]: TOKEN })],
])("an addresses file holding %s", (_, text) => {
  beforeEach(async () => {
    await writeFile(file(), text);
  });

  it("fails push.status with a fixed error that quotes none of the file", async () => {
    const status = pushCommands(service().status)["push.status"].run({}, { warnings: [], format: "json" });

    const failure = await Promise.resolve(status).catch((error: unknown) => error);

    expect(inspect(failure)).not.toContain(TOKEN);
    expect(failure).toMatchObject({ message: FIXED });
    expect(failure).not.toHaveProperty("cause");
  });

  it("logs the failed sweep with the fixed error and none of the file", async () => {
    const lines = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await service().sweep();

    const logged = lines.mock.calls.join("\n");
    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain(FIXED);
  });
});
