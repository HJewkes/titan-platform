import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeWav } from "@titan-design/speech-tts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runCli } from "../cli.js";
import { tempRoot } from "../corpus/fixtures.test-helpers.js";
import type { Devices, Running } from "./devices.js";
import { chirpSignal, fakeProbeSpawner } from "./fake-probe.test-helpers.js";
import type { ClipSource, RunDeps } from "./run.js";
import type { DetectorFactory } from "./session.js";
import { defaultTakesRule } from "./takes.js";

const RUN_DATE = new Date("2026-12-12T10:00:00.000Z");
const RUN_NAME = "2026-12-12T10-00-00-000Z-none-mid";

const TINY = { id: "tiny", interruption: 1, stopWord: 0, backchannel: 0, replyOnlyMinutes: 0.05, ownerOnly: 0 };

/** A rule with one interruption take and one reply-only take (or the counts given), so a run takes a fraction of a second. */
function tinyTakesRule(counts: Partial<typeof TINY> = {}): string {
  const rule = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(defaultTakesRule(), "utf8")));
  const path = join(tempRoot(), "takes.json");
  writeFileSync(path, JSON.stringify({ ...rule, chirp: { amp: 0.5, gapMs: 20 }, rows: [{ ...TINY, ...counts }] }));
  return path;
}

function fakeClips(): ClipSource {
  const reply = Float32Array.from({ length: 48_000 * 10 }, (_, i) => 0.1 * Math.sin(i / 7));
  return {
    catalogue: () => [{ id: "rig-replies/r01/af_heart", durationMs: 10_000 }, { id: "owner-sim/interruption/i01/am_michael", durationMs: 1_000 }],
    pcm48k: () => Promise.resolve(reply),
    file: (id) => `/clips/${id}.wav`,
  };
}

interface DeviceLog {
  calls: string[];
  volume: number;
}

function fakeDevices(log: DeviceLog, overrides: Partial<Devices> = {}): Devices {
  const proc = (what: string): Running => {
    log.calls.push(what);
    let stop!: (code: number | null) => void;
    const done = new Promise<number | null>((resolve) => (stop = resolve));
    return { pid: 7, done, stop: () => (log.calls.push(`stop ${what.split(" ")[0]}`), stop(0)) };
  };
  return {
    startWitness: (file, mic) => proc(`witness ${mic}`),
    playOwner: (file, speakers) => proc(`owner ${file} ${speakers}`),
    readVolume: () => Promise.resolve(log.volume),
    setVolume: (v) => Promise.resolve(void (log.volume = v, log.calls.push(`volume ${v}`))),
    defaultOutput: () => Promise.resolve("Test Speakers"),
    onBattery: () => Promise.resolve(false),
    keepAwake: (pid) => proc(`awake ${pid}`),
    ...overrides,
  };
}

interface Rig {
  code: number;
  lines: string[];
  runDir: string;
}

async function rigRun(argv: string[], run: Omit<RunDeps, "write">, takesRule = tinyTakesRule()): Promise<Rig> {
  const lines: string[] = [];
  const write = (line: string): number => lines.push(line);
  const args = ["rig", "run", "--condition", "none", "--volume", "mid", "--probe", "audio-probe", "--takes", "tiny", "--takes-rule", takesRule, ...argv];
  const code = await runCli(args, write, write, undefined, undefined, undefined, { write, run: { date: () => RUN_DATE, clips: fakeClips(), ...run } });
  return { code, lines, runDir: join(run.env?.PERCEPTION_PRIVATE_DIR ?? "", "rig", RUN_NAME) };
}

const LogLine = z.record(z.string(), z.unknown());
const logOf = (dir: string): Array<Record<string, unknown>> =>
  readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map((line) => LogLine.parse(JSON.parse(line)));

const TakesFile = z.object({ vad: z.string().optional(), takes: z.array(z.object({ id: z.string(), type: z.string(), vad: z.string().optional() })) });
const takesFileOf = (runDir: string) => TakesFile.parse(JSON.parse(readFileSync(join(runDir, "takes.json"), "utf8")));
const takesOf = (runDir: string) => takesFileOf(runDir).takes;
const TakeVad = z.object({ take: z.object({ vad: z.string().optional() }) });
const TakeMeta = z.object({ streams: z.record(z.string(), z.object({ firstIdx: z.number().nullable().optional(), samples: z.number().optional() })) });

describe("titan-perception rig run, probe failures", () => {
  afterEach(() => void vi.useRealTimers());

  const oneInterruption = () => tinyTakesRule({ replyOnlyMinutes: 0 });
  const privateEnv = () => ({ PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") });

  it("fails and restores the volume when the probe exits after the end chirp starts", async () => {
    const log: DeviceLog = { calls: [], volume: 30 };
    const probes = fakeProbeSpawner({ breakAt: { event: "chirp", nth: 2, by: "exit" } });

    const { code, lines } = await rigRun([], { env: privateEnv(), spawnProbe: probes.spawn, devices: fakeDevices(log) }, oneInterruption());

    expect(code).toBe(1);
    expect(lines.at(-1)).toContain("probe exited mid-run");
    expect(log.volume).toBe(30);
  });

  it("stops the witness and the owner player when the probe exits partway through a take", async () => {
    const log: DeviceLog = { calls: [], volume: 30 };
    const probes = fakeProbeSpawner({ breakAt: { event: "chirp", nth: 2, by: "exit" } });

    await rigRun([], { env: privateEnv(), spawnProbe: probes.spawn, devices: fakeDevices(log) }, oneInterruption());

    expect(log.calls.filter((c) => c === "stop witness" || c === "stop owner")).toEqual(["stop witness", "stop owner"]);
  });

  // The reply's end is still awaited when the onset wait fails; unheld, vitest fails the run on its rejection.
  it("fails cleanly when the probe exits before the owner's onset, never starting the owner", async () => {
    const log: DeviceLog = { calls: [], volume: 30 };
    const probes = fakeProbeSpawner({ breakAt: { event: "replyStart", nth: 1, by: "exit" } });

    const { code } = await rigRun([], { env: privateEnv(), spawnProbe: probes.spawn, devices: fakeDevices(log) }, oneInterruption());

    expect(code).toBe(1);
    expect(log.calls.filter((c) => c.includes("owner"))).toEqual([]);
    expect(log.volume).toBe(30);
  });

  it("fails a take once its deadline passes when the probe stays up but stops sending frames", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const log: DeviceLog = { calls: [], volume: 30 };
    const probes = fakeProbeSpawner({ breakAt: { event: "chirp", nth: 2, by: "stall" } });

    const running = rigRun([], { env: privateEnv(), spawnProbe: probes.spawn, devices: fakeDevices(log) }, oneInterruption());
    while (!probes.spawned[0]?.stalled) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(60_000);
    const { code, lines } = await running;

    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/did not finish within \d+ ms/);
    expect(log.calls.slice(-1)).toEqual(["volume 30"]);
  });
});

describe("titan-perception rig run", () => {
  it("writes the take list before the probe starts, then per take a reference that opens and closes on a chirp", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const probes = fakeProbeSpawner();
    let listWritten: boolean | undefined;
    const spawnProbe = (command: string, args: readonly string[]) => {
      listWritten = existsSync(join(env.PERCEPTION_PRIVATE_DIR, "rig", RUN_NAME, "takes.json"));
      return probes.spawn(command, args);
    };
    const devices: DeviceLog = { calls: [], volume: 30 };

    const { code, lines, runDir } = await rigRun([], { env, spawnProbe, devices: fakeDevices(devices) });

    expect(lines.at(-1)).toMatch(/^rig run: 2 takes in /);
    expect(code).toBe(0);
    expect(listWritten).toBe(true);
    expect(probes.spawned[0]!.args).toEqual(["run", "--vp", "bypass", "--ducking", "min", "--buffer", "512"]);
    const takes = takesOf(runDir);
    for (const take of takes) {
      const log = logOf(join(runDir, take.id));
      const chirps = log.filter((e) => e.what === "chirp").map((e) => Number(e.idx));
      const ren = log.filter((e) => e.kind === "ren");
      expect(chirps).toHaveLength(2);
      expect(ren[0]!.idx).toBe(chirps[0]);
      expect(Number(ren.at(-1)!.idx) + Number(ren.at(-1)!.n)).toBeGreaterThanOrEqual(chirps[1]! + 960);
      const ref = decodeWav(readFileSync(join(runDir, take.id, "ref.wav"))).samples;
      expect(ref[480]).toBeCloseTo(chirpSignal()[480]!, 3);
    }
    expect(devices.calls.filter((c) => c.startsWith("owner"))).toEqual(["owner /clips/owner-sim/interruption/i01/am_michael.wav Test Speakers"]);
    expect(devices.calls.filter((c) => c.startsWith("volume"))).toEqual(["volume 50", "volume 30"]);
  });

  it("refuses a private root inside a git work tree before any process starts", async () => {
    const repo = tempRoot();
    mkdirSync(join(repo, ".git"));
    const probes = fakeProbeSpawner();
    const devices: DeviceLog = { calls: [], volume: 30 };

    const { code, lines } = await rigRun([], { env: { PERCEPTION_PRIVATE_DIR: join(repo, "private") }, spawnProbe: probes.spawn, devices: fakeDevices(devices) });

    expect(code).toBe(1);
    expect(lines.at(-1)).toContain("is inside the git work tree");
    expect(probes.spawned).toHaveLength(0);
    expect(devices.calls).toEqual([]);
  });

  it("refuses to start on battery or when the default output is not the named speakers", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const probes = fakeProbeSpawner();
    const log: DeviceLog = { calls: [], volume: 30 };

    const battery = await rigRun([], { env, spawnProbe: probes.spawn, devices: fakeDevices(log, { onBattery: () => Promise.resolve(true) }) });
    const speakers = await rigRun(["--speakers", "Other Speakers"], { env, spawnProbe: probes.spawn, devices: fakeDevices(log) });

    expect(battery.lines.at(-1)).toBe("the Mac is on battery; rig run needs mains power");
    expect(speakers.lines.at(-1)).toBe("default output is Test Speakers, not Other Speakers");
    expect(probes.spawned).toHaveLength(0);
  });

  it("sends the detector's stop to the probe and logs the decision in the take", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const probes = fakeProbeSpawner();
    const stopsOnce: DetectorFactory = (take) => {
      let pushed = 0;
      return { push: () => (take.type === "interruption" && ++pushed === 200 ? "stop" : undefined) };
    };

    const { code, runDir } = await rigRun([], { env, spawnProbe: probes.spawn, devices: fakeDevices({ calls: [], volume: 30 }), detector: stopsOnce });

    expect(code).toBe(0);
    expect(probes.spawned[0]!.received.filter((f) => f.typeByte === "S")).toEqual([{ typeByte: "S", header: { rampMs: 10 } }]);
    const take = takesOf(runDir).find((t) => t.type === "interruption")!;
    const log = logOf(join(runDir, take.id));
    expect(log.find((e) => e.kind === "detector")).toMatchObject({ action: "stop" });
    expect(log.find((e) => e.what === "replyEnd")).toMatchObject({ complete: false });
  });

  it("records the --vad row in the take list and in every take, and hands it to the detector", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const seen: (string | undefined)[] = [];
    const detector: DetectorFactory = (take) => (seen.push(take.vad), { push: () => undefined });

    const { code, runDir } = await rigRun(["--vad", "v6.3"], { env, spawnProbe: fakeProbeSpawner().spawn, devices: fakeDevices({ calls: [], volume: 30 }), detector });

    expect(code).toBe(0);
    const list = takesFileOf(runDir);
    expect(list.vad).toBe("v6.3");
    expect(list.takes.map((t) => t.vad)).toEqual(["v6.3", "v6.3"]);
    for (const take of list.takes) expect(TakeVad.parse(JSON.parse(readFileSync(join(runDir, take.id, "take.json"), "utf8"))).take.vad).toBe("v6.3");
    expect(seen).toEqual(["v6.3", "v6.3"]);
  });

  it("refuses a --vad row that rig/bargein.json does not have, before any process starts", async () => {
    const probes = fakeProbeSpawner();
    const log: DeviceLog = { calls: [], volume: 30 };

    const { code, lines } = await rigRun(["--vad", "v5"], { env: { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") }, spawnProbe: probes.spawn, devices: fakeDevices(log) });

    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/no VAD row v5/);
    expect(probes.spawned).toHaveLength(0);
    expect(log.calls).toEqual([]);
  });

  it("plays silence between the chirps of an owner-only take while the owner clip plays", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const log: DeviceLog = { calls: [], volume: 30 };
    const rule = tinyTakesRule({ interruption: 0, replyOnlyMinutes: 0, ownerOnly: 1 });

    const { code, runDir } = await rigRun([], { env, spawnProbe: fakeProbeSpawner().spawn, devices: fakeDevices(log) }, rule);

    expect(code).toBe(0);
    const [take] = takesOf(runDir);
    expect(take!.type).toBe("ownerOnly");
    const ref = decodeWav(readFileSync(join(runDir, take!.id, "ref.wav"))).samples;
    const between = ref.subarray(960 + 960, ref.length - 960 - 960);
    expect(between.length).toBeGreaterThan(48_000 * 2);
    expect(Math.max(...between.map(Math.abs))).toBe(0);
    expect(log.calls.filter((c) => c.startsWith("owner"))).toEqual(["owner /clips/owner-sim/interruption/i01/am_michael.wav Test Speakers"]);
  });

  it("never asks the detector about an owner-only take, so a stop cannot cut the near-end reference short", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const asked: string[] = [];
    const detector: DetectorFactory = (take) => (asked.push(take.type), { push: () => "stop" });
    const rule = tinyTakesRule({ replyOnlyMinutes: 0, ownerOnly: 1 });

    const { code, runDir } = await rigRun([], { env, spawnProbe: fakeProbeSpawner().spawn, devices: fakeDevices({ calls: [], volume: 30 }), detector }, rule);

    expect(code).toBe(0);
    expect(asked).toEqual(["interruption"]);
    const ownerOnly = takesOf(runDir).find((t) => t.type === "ownerOnly")!;
    expect(logOf(join(runDir, ownerOnly.id)).some((e) => e.kind === "detector")).toBe(false);
  });

  it("in the aec3 condition stores the cleaned stream on the capture counter beside the raw mic, untrimmed", async () => {
    const env = { PERCEPTION_PRIVATE_DIR: join(tempRoot(), "private") };
    const passThrough = () => Promise.resolve({ analyze: () => undefined, processSize: ([d]: Float32Array[]) => d!.length, process: ([o]: Float32Array[], [d]: Float32Array[]) => o!.set(d!), free: () => undefined });
    const lines: string[] = [];
    const write = (line: string): number => lines.push(line);
    const args = ["rig", "run", "--condition", "aec3", "--volume", "mid", "--probe", "audio-probe", "--takes", "tiny", "--takes-rule", tinyTakesRule()];
    const run = { env, date: () => RUN_DATE, clips: fakeClips(), spawnProbe: fakeProbeSpawner().spawn, devices: fakeDevices({ calls: [], volume: 30 }) };

    const code = await runCli(args, write, write, undefined, undefined, undefined, { write, aec3Factory: passThrough, run });

    expect(code).toBe(0);
    const runDir = join(env.PERCEPTION_PRIVATE_DIR, "rig", RUN_NAME.replace("-none-", "-aec3-"));
    const takes = takesOf(runDir);
    const meta = TakeMeta.parse(JSON.parse(readFileSync(join(runDir, takes[0]!.id, "take.json"), "utf8")));
    expect(meta.streams.aec3!.firstIdx).toBe(meta.streams.mic!.firstIdx);
    expect(decodeWav(readFileSync(join(runDir, takes[0]!.id, "aec3.wav"))).samples.length).toBe(meta.streams.aec3!.samples);
  });
});
