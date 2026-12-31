import { describe, expect, it } from "vitest";
import { runCli } from "./cli.js";
import type { CliDeps, CliIo } from "./cli-types.js";
import { EXIT } from "./exit-codes.js";

const DUE = { slug: "demo", id: "DM-1", status: "open", severity: "low", created: "2020-01-01", tags: ["follow-up:DM-9"] };

async function cli(argv: string[]) {
  const out: string[] = [];
  const commands: string[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    commands.push(String(url).split("/rpc/")[1]!);
    const tasks = String(init?.body).includes('"closed"') ? [] : [DUE, { ...DUE, id: "DM-2", severity: "high" }];
    return new Response(JSON.stringify({ ok: true, data: { tasks } }));
  };
  const io: CliIo = { stdout: (text) => out.push(text), stderr: () => undefined, env: {} };
  const deps: CliDeps = { workflows: [], routes: [], fetch };
  return { code: await runCli(argv, io, deps), out: out.join(""), commands };
}

describe("titan-factory follow-up-expiry", () => {
  it("prints the ids and count of a dry run and writes nothing", async () => {
    const run = await cli(["follow-up-expiry", "--dry-run"]);

    expect(run.code).toBe(EXIT.OK);
    expect(run.out).toBe("demo/DM-1\n1 follow-up task(s) would be closed\n");
    expect(run.commands).toEqual(["task.list", "task.list"]);
  });

  it("refuses to run without --dry-run", async () => {
    const run = await cli(["follow-up-expiry"]);

    expect(run.code).toBe(EXIT.USAGE);
    expect(run.commands).toEqual([]);
  });
});
