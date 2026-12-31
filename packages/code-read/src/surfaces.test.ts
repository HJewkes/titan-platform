import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { silentLogger, startDaemon, type DaemonHandle, type Surface } from "@titan-design/daemon";
import type { CheckRule } from "@titan-design/code-graph";
import { createRegistry, invokeCommand, type BaseContext } from "@titan-design/registry";
import type { JsonEnvelope } from "@titan-design/rpc-protocol";
import { COMMAND_NAMES, type CommandName } from "./query/contract.js";
import { registerCodeReadCommands } from "./register.js";
import { makeFixtureRepo, type FixtureRepo } from "./test-fixtures.js";

interface SurfaceContext extends BaseContext {
  surface: Surface | "in-process";
}

const CALLS: [CommandName, Record<string, unknown>][] = [
  ["api.describe", {}],
  ["snapshot.list", { ref: "main", limit: 5 }],
  ["hierarchy.get", { depth: 3, metrics: ["loc", "cognitive_max", "churn_30d_commits"], baseline: "main" }],
  ["node.get", { id: "src/util/" }],
  ["node.get", { id: "src/math.ts#add", baseline: 1 }],
  ["node.resolve", { query: "src/util/strings.ts:3" }],
  ["node.resolve", { query: "sh", limit: 5 }],
  ["findings.list", { facets: true, sort: "path", order: "asc" }],
  ["findings.list", { scope: "src/util/", baseline: "main" }],
  ["finding.get", { id: "no-math|src/index.ts|src/math.ts" }],
  ["finding.get", { id: "max-loc|src/math.ts", context_lines: 0 }],
  ["node.neighbors", { id: "src/math.ts" }],
  ["deps.matrix", { scope: "src/", baseline: "main" }],
  ["node.neighbors", { id: "src/math.ts#add", direction: "in", metrics: ["utilization"] }],
];

const RULES: CheckRule[] = [
  { id: "max-loc", type: "metric-max", metric: "loc", kind: "file", max: 2 },
  { id: "no-math", type: "forbid-import", from: "src/index.ts", to: "src/math.ts", severity: "warning" },
];

let repo: FixtureRepo;
let stateDir: string;
let daemon: DaemonHandle | undefined;
let port = 0;
const registry = createRegistry<SurfaceContext>();

beforeAll(async () => {
  repo = await makeFixtureRepo();
  repo.commit("init");
  await repo.index("main");
  registerCodeReadCommands(registry, { openStore: () => repo.store, rules: () => RULES, repoRoot: repo.dir });
  stateDir = await mkdtemp(path.join(os.tmpdir(), "code-read-daemon-"));
  daemon = await startDaemon({
    registry,
    createContext: (surface) => ({ warnings: [], format: "json", surface }),
    version: "0.0.0-test",
    stateDir,
    port: 0,
    toolPrefix: "codewatch__",
    logger: silentLogger,
  });
  port = daemon.port;
}, 60_000);

afterAll(async () => {
  await daemon?.close();
  await rm(stateDir, { recursive: true, force: true });
  await repo.cleanup();
});

const MCP_TRANSPORT = { requestInit: { headers: { "x-titan-client": "test" } } };

async function inProcess(name: CommandName, args: unknown): Promise<JsonEnvelope<unknown>> {
  const { envelope } = await invokeCommand(registry.get(name)!, args, { warnings: [], format: "json", surface: "in-process" });
  return envelope;
}

async function overRpc(name: CommandName, args: unknown): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}/rpc/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-titan-client": "test" },
    body: JSON.stringify(args),
  });
  return response.json();
}

function firstText(content: unknown): string {
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  if (typeof first === "object" && first !== null && "text" in first && typeof first.text === "string") return first.text;
  throw new Error("the MCP tool result has no text content");
}

describe("the same commands on every surface", () => {
  it.each(CALLS)("%s %j answers identically in process and over the daemon's /rpc", async (name, args) => {
    const local = await inProcess(name, args);

    expect(local.ok).toBe(true);
    expect(await overRpc(name, args)).toEqual(local);
  });

  it.each(CALLS)("%s %j answers identically as an MCP tool", async (name, args) => {
    const client = new Client({ name: "code-read-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), MCP_TRANSPORT));
    const tool = `codewatch__${name.replaceAll(".", "__")}`;

    const result = await client.callTool({ name: tool, arguments: args });
    await client.close();

    expect(JSON.parse(firstText(result.content))).toEqual(await inProcess(name, args));
  });

  it("lists every command as an MCP tool until the registry can filter surfaces", async () => {
    const client = new Client({ name: "code-read-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), MCP_TRANSPORT));

    const { tools } = await client.listTools();
    await client.close();

    expect(tools.map((t) => t.name).sort()).toEqual(COMMAND_NAMES.map((n) => `codewatch__${n.replaceAll(".", "__")}`));
  });

  it("answers bad arguments over /rpc with HTTP 400 and DATAERR", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/rpc/snapshot.list`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-titan-client": "test" },
      body: JSON.stringify({ limit: "many" }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, code: 65 });
  });
});
