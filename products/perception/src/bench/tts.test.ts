import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { benchTable, readRun } from "./table.js";
import { addTtsCommand } from "./tts.js";
import { fakeClock, fakeEngine } from "./tts/fakes.test-helpers.js";
import type { RepliesRule } from "./tts/replies.js";
import { runTtsBench } from "./tts/run.js";

const rule = (replies: RepliesRule["replies"], warmups = 0): RepliesRule => ({ tokensPerSecond: 50, warmups, readings: [{ written: "vitest", spoken: "vee test" }], replies });

describe("bench tts", () => {
  it("times first audio from the first token: 200 ms of synthesis after a sentence closing at 80 ms is 280", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock, { synthMs: 200 });

    const run = await runTtsBench(async () => engine, rule([{ id: "r1", text: "One two three four five. Six seven." }]), clock);

    expect(run.replies[0]).toMatchObject({ status: "ok", sentences: 2, metrics: { firstAudioMs: 280 } });
  });

  it("speaks the warm-ups and drops them, and gives each reply the spoken readings", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock);
    const replies = [{ id: "r1", text: "Run vitest." }, { id: "r2", text: "Done." }];

    const run = await runTtsBench(async () => engine, rule(replies, 1), clock);

    expect(run.replies.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(engine.spoken).toEqual(["Hello.", "Run vee test.", "Run vee test.", "Done."]);
  });

  it("fails a reply with a word the engine cannot read, without speaking it", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock, { unreadable: ["vee"] });

    const run = await runTtsBench(async () => engine, rule([{ id: "r1", text: "Run vitest." }]), clock);

    expect(run.replies[0]).toEqual({ id: "r1", status: "failed", reason: "fake cannot read: vee" });
    expect(engine.spoken).toEqual(["Hello."]);
  });

  it("counts the cold load through the first one-word sentence", async () => {
    const clock = fakeClock();
    const engine = fakeEngine(clock, { synthMs: 50 });
    const load = async () => {
      clock.advance(700);
      return engine;
    };

    const run = await runTtsBench(load, rule([{ id: "r1", text: "Done." }]), clock);

    expect(run.coldLoadMs).toBe(750);
  });

  it("writes a run that bench table shows under its T1 row", async () => {
    const out = mkdtempSync(join(tmpdir(), "bench-tts-"));
    const repliesFile = join(out, "replies.json");
    writeFileSync(repliesFile, JSON.stringify(rule([{ id: "r1", text: "Done." }])));
    const clock = fakeClock();
    const lines: string[] = [];
    const bench = new Command("bench").exitOverride();
    addTtsCommand(bench, { write: (l) => lines.push(l), env: {}, clock, engine: async () => fakeEngine(clock), gitSha: async () => "c".repeat(40) });

    await bench.parseAsync(["tts", "--engine", "pocket", "--out", join(out, "run"), "--replies", repliesFile], { from: "user" });

    const table = { rows: [{ id: "T1", measurement: "First audio", pipeline: "tts-fake", sets: ["replies"] }] };
    const markdown = benchTable([readRun(join(out, "run"))], table, join(out, "results.md"));
    const line = markdown.split("\n").find((l) => l.startsWith("| T1"))!;
    expect(line).toMatch(/\| T1 First audio \| tts-fake \| fake-cpu-1 \(cpu, 1 threads\) \| replies \| generated \| 1 \|/);
    expect(line).toContain("TTS replies failed / n 0 / 1; first audio p50/p90 ms 200 / 200;");
    expect(line).not.toMatch(/wakes\/h|latency p10/);
    expect(readFileSync(join(out, "run", "clips.txt"), "utf8")).toBe("r1\n");
  });
});
