/** Every lease file lives in a per-test temp AGENT_CHAT_HOME; hostnames are fake unless the server test needs this machine's own. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@titan-design/daemon";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertHostLease } from "./serve-host-lease.js";
import { startFactoryServer } from "./serve.js";

let home: string;
let file: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "factory-lease-"));
  file = join(home, "factory-host");
  vi.stubEnv("AGENT_CHAT_HOME", home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("factory host lease", () => {
  it("allows a start when no lease file exists", () => {
    expect(() => assertHostLease("build-box")).not.toThrow();
  });

  it.each([
    ["this host", "build-box\n"],
    ["this host inside whitespace", "  build-box \n"],
    ["this host in another case", "Build-Box\n"],
  ])("allows a start when the lease names %s", (_label, leased) => {
    writeFileSync(file, leased);
    expect(() => assertHostLease("build-box")).not.toThrow();
  });

  it.each([
    ["another host", "other-box"],
    ["the same host with a domain suffix", "build-box.local"],
  ])("refuses when the lease names %s, naming both hosts and the file", (_label, leased) => {
    writeFileSync(file, `${leased}\n`);
    expect(() => assertHostLease("build-box")).toThrow(`factory host lease ${file} names host "${leased}", but this host is "build-box"; refusing to start`);
  });

  it("refuses when the lease file is empty", () => {
    writeFileSync(file, " \n");
    expect(() => assertHostLease("build-box")).toThrow(`factory host lease ${file} is empty; refusing to start`);
  });

  it("refuses when the lease file cannot be read", () => {
    mkdirSync(file);
    expect(() => assertHostLease("build-box")).toThrow(`factory host lease ${file} is unreadable`);
  });
});

describe("titan-factory serve under the factory host lease", () => {
  it("refuses before opening the database when the lease names another host", async () => {
    writeFileSync(file, `not-${hostname()}\n`);
    const dbPath = join(home, "factory.db");

    const started = startFactoryServer({ dbPath, workflows: [], routes: [], port: 0, logger: silentLogger });

    await expect(started).rejects.toThrow(`but this host is "${hostname()}"; refusing to start`);
    expect(existsSync(dbPath)).toBe(false);
  });
});
