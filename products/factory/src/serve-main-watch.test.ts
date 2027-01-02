import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@titan-design/daemon";
import { fakeSha, successRun } from "@titan-design/github";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startFactoryServer, type FactoryServer, type FactoryServerOptions } from "./serve.js";
import { REPO } from "./test-support/land.js";
import { shepherdFixture, type ShepherdFixture } from "./test-support/shepherd.js";

const RED = fakeSha("red");
const NEWER = fakeSha("newer");

const dirs: string[] = [];
const servers: FactoryServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

async function serve(fixture: ShepherdFixture, dbPath: string, extra: Partial<FactoryServerOptions> = {}): Promise<FactoryServer> {
  const server = await startFactoryServer({ dbPath, workflows: fixture.workflows, routes: fixture.routes, port: 0, logger: silentLogger, resyncOnStart: false, github: { status: () => "ok", refresh: async () => undefined }, ...extra });
  servers.push(server);
  return server;
}

/** The main watch ticks once at start and then minutes later, so the freeze has to be on disk before that server starts. */
async function freezeOnDisk(fixture: ShepherdFixture, dbPath: string): Promise<void> {
  const server = await serve(fixture, dbPath);
  fixture.routes.shepherd!.freeze!.get().freeze(REPO, RED);
  servers.splice(servers.indexOf(server), 1);
  await server.close();
}

describe("serve's freeze store on the main CI watch", () => {
  it("thaws a frozen repo whose newer main is green", async () => {
    const dir = mkdtempSync(join(tmpdir(), "serve-main-watch-"));
    dirs.push(dir);
    const dbPath = join(dir, "factory.sqlite3");
    const fixture = shepherdFixture();
    fixture.fake.refs.set("main", NEWER);
    fixture.fake.setRuns(NEWER, [successRun("validate", 1), successRun("dag-check", 2)]);
    await freezeOnDisk(fixture, dbPath);

    await serve(fixture, dbPath, { mainWatch: { hubSeat: () => undefined, send: async () => undefined } });

    await vi.waitFor(() => expect(fixture.routes.shepherd!.freeze!.get().isFrozen(REPO)).toBe(false));
  });
});
