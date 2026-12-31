import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDaemon, type DaemonHandle } from "./daemon.js";
import { parseJsonBody } from "./json-body.js";
import { silentLogger } from "./logger.js";
import { createTestContext, createTestRegistry } from "./test-fixtures.js";

const EMPTY = "";
const WHITESPACE = " \r\n\t ";
const INVALID = "{not json";
const VALID = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';

let stateDir: string;
let handle: DaemonHandle;

beforeAll(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), "titan-daemon-"));
  handle = await startDaemon({
    registry: createTestRegistry(),
    createContext: createTestContext,
    version: "1.2.3",
    stateDir,
    port: 0,
    logger: silentLogger,
    toolPrefix: "test__",
  });
});

afterAll(async () => {
  await handle.close();
  await rm(stateDir, { recursive: true, force: true });
});

function post(route: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "x-titan-client": "test" };
    const req = request({ host: "127.0.0.1", port: handle.port, path: route, method: "POST", headers }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const rpc = (body: string) => post("/rpc/boom", body);
const mcp = (body: string) => post("/mcp", body);

describe("parseJsonBody", () => {
  it.each([EMPTY, WHITESPACE])("reads %j as empty", (raw) => {
    expect(parseJsonBody(raw)).toEqual({ kind: "empty" });
  });

  it("reads a body that is not JSON as invalid", () => {
    expect(parseJsonBody(INVALID)).toEqual({ kind: "invalid" });
  });

  it("returns the parsed value of a JSON body, null included", () => {
    expect(parseJsonBody(' {"a":1} ')).toEqual({ kind: "value", value: { a: 1 } });
    expect(parseJsonBody("null")).toEqual({ kind: "value", value: null });
  });
});

describe("a body sent to both /rpc and /mcp", () => {
  it("is refused the same way on both when it is not JSON", async () => {
    const [viaRpc, viaMcp] = [await rpc(INVALID), await mcp(INVALID)];

    expect(viaRpc).toEqual({ status: 400, body: '{"ok":false,"error":"Invalid JSON body","code":64}' });
    expect(viaMcp).toEqual(viaRpc);
  });

  it("is accepted as JSON on both when it is valid", async () => {
    const [viaRpc, viaMcp] = [await rpc(VALID), await mcp(VALID)];

    // `boom` throws, so reaching it proves the body parsed.
    expect(viaRpc.body).toContain("kaboom");
    expect(viaMcp.status).toBe(200);
    expect(viaMcp.body).toContain("test__boom");
  });

  it("runs the command on /rpc when it is empty or only whitespace", async () => {
    const empty = await rpc(EMPTY);

    expect(empty.body).toContain("kaboom");
    expect(await rpc(WHITESPACE)).toEqual(empty);
  });

  it("is rejected by the MCP transport on /mcp when it is empty or only whitespace", async () => {
    const empty = await mcp(EMPTY);

    expect(empty.status).toBe(400);
    expect(JSON.parse(empty.body)).toMatchObject({ error: { code: -32700 } });
    expect(await mcp(WHITESPACE)).toEqual(empty);
  });
});
