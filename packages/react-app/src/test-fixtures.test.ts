import { createServer as createHttpServer } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { createTestRegistry, startTestDaemon, testLiveSource } from "./test-fixtures.js";

/**
 * Holds the port briefly. A parallel test's socket can take the freed port before the squatter
 * does; that is the same "briefly held" case, so EADDRINUSE resolves instead of going uncaught.
 */
function squat(port: number, holdMs: number): Promise<void> {
  const squatter: Server = createServer();
  return new Promise<void>((resolve, reject) => {
    squatter.once("error", (err: NodeJS.ErrnoException) => (err.code === "EADDRINUSE" ? resolve() : reject(err)));
    squatter.listen(port, "127.0.0.1", () => {
      setTimeout(() => squatter.close(), holdMs);
      resolve();
    });
  });
}

describe("startTestDaemon", () => {
  it("restarts on the same port once another socket that briefly held it lets go", async () => {
    const daemon = await startTestDaemon(createTestRegistry());
    const port = daemon.handle.port;
    try {
      await daemon.handle.close();
      await squat(port, 100);

      await daemon.restart();

      expect(daemon.handle.port).toBe(port);
      expect((await fetch(`${daemon.origin}/health`)).ok).toBe(true);
    } finally {
      await daemon.close();
    }
  });
});

/**
 * Resets a connection that carries a second request, which is what a pooled socket meets when its
 * daemon restarted and the client has not yet read the close.
 */
async function startStaleSocketServer(): Promise<{ origin: string; close(): Promise<void> }> {
  const used = new WeakSet<Socket>();
  const server = createHttpServer((req, res) => {
    if (used.has(req.socket)) return void req.socket.resetAndDestroy();
    used.add(req.socket);
    req.resume().on("end", () => res.end(JSON.stringify({ ok: true, data: null })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the stale-socket server has no port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => (server.close(() => resolve()), server.closeAllConnections())),
  };
}

describe("testLiveSource", () => {
  it("never sends a call over a connection an earlier call used", async () => {
    const server = await startStaleSocketServer();
    try {
      const source = testLiveSource(server);

      const first = await source.call("note.list", {});
      // fetch returns a finished socket to its pool a tick after the response, so let that happen.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = await source.call("note.list", {});

      expect([first.ok, second.ok]).toEqual([true, true]);
    } finally {
      await server.close();
    }
  });
});
