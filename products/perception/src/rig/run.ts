import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clipPath } from "@titan-design/media-replay";
import { resample } from "@titan-design/speech-stt";
import { decodeWav } from "@titan-design/speech-tts";
import type { Command } from "commander";
import { z } from "zod";
import { readRule } from "../bench/rules.js";
import { readManifest } from "../corpus/manifest.js";
import { corpusRoot, defaultManifestPath, PACKAGE_DIR, privateRoot } from "../paths.js";
import { aec3, type Aec3Factory } from "./aec3.js";
import { readBargeRule, vadRow } from "./barge.js";
import { macDevices, spawnPiped, type Devices, type Running } from "./devices.js";
import { CHIRP_SAMPLES, PROBE_RATE, startProbe, type PipedSpawner } from "./probe.js";
import { ProbeSession, type DetectorFactory } from "./session.js";
import { checkDisk, checkPrivateRoot, readStorageRule } from "./storage.js";
import { TakeRecorder, TAKE_WITNESS } from "./take-recorder.js";
import { CONDITIONS, readTakesRule, scheduleTakes, type CatalogueClip, type Condition, type Take, type TakesRule } from "./takes.js";

const VolumesRule = z.object({
  mic: z.string().min(1),
  speakers: z.string().min(1),
  rows: z.array(z.object({ id: z.string().min(1), volume: z.number().int().min(0).max(100) })),
});

/** Corpus clips by manifest id: the catalogue the scheduler draws from, 48 kHz PCM for the probe, a file for sox. */
export interface ClipSource {
  catalogue(): CatalogueClip[];
  pcm48k(id: string): Promise<Float32Array>;
  file(id: string): string;
}

export interface RunDeps {
  write: (line: string) => void;
  env?: Readonly<Record<string, string | undefined>>;
  spawnProbe?: PipedSpawner;
  devices?: Devices;
  /** The barge-in detector; unset, one that never acts, so takes record the undisturbed reply. */
  detector?: DetectorFactory;
  aec3Factory?: Aec3Factory;
  clips?: ClipSource;
  freeBytes?: (path: string) => Promise<number>;
  now?: () => bigint;
  date?: () => Date;
}

interface RunOptions {
  condition: Condition;
  volume: string;
  takes: string;
  probe: string;
  vad?: string;
  mic?: string;
  speakers?: string;
  seed?: number;
  takesRule?: string;
  volumesRule?: string;
  storageRule?: string;
  bargeRule?: string;
}

const neverActs: DetectorFactory = () => ({ push: () => undefined });
// Mic, reference, witness and AEC3 output, each 16-bit.
const STORED_STREAMS = 4;
const BYTES_PER_SAMPLE = 2;
/** How far past its own length a take may run before the probe counts as stalled. */
const TAKE_GRACE_MS = 30_000;

function corpusClips(env: RunDeps["env"]): ClipSource {
  const manifest = readManifest(defaultManifestPath());
  const root = corpusRoot({ env });
  const audio = new Map(manifest.clips.filter((c) => c.kind === "audio").map((c) => [c.id, c]));
  const find = (id: string) => {
    const clip = audio.get(id);
    if (!clip) throw new Error(`no audio clip ${id} in the corpus manifest`);
    return clip;
  };
  return {
    catalogue: () => [...audio.values()].map((c) => ({ id: c.id, durationMs: c.format.durationUs / 1000 })),
    file: (id) => clipPath(root, find(id).sha256, find(id).ext),
    pcm48k: async (id) => {
      const decoded = decodeWav(await readFile(clipPath(root, find(id).sha256, find(id).ext)));
      return decoded.sampleRate === PROBE_RATE ? decoded.samples : resample(decoded, PROBE_RATE).samples;
    },
  };
}

const takeMs = (take: Take, rule: TakesRule): number => take.replyMs + 2 * rule.chirp.gapMs + (2 * CHIRP_SAMPLES * 1000) / PROBE_RATE;

function estimateBytes(takes: readonly Take[], rule: TakesRule): number {
  const ms = takes.reduce((sum, t) => sum + takeMs(t, rule), 0);
  return (ms / 1000) * PROBE_RATE * BYTES_PER_SAMPLE * STORED_STREAMS;
}

/** The refusals that need no device: the private root's location and the disk. */
async function preflightStorage(root: string, takes: readonly Take[], rules: { takes: TakesRule; storagePath?: string }, deps: RunDeps): Promise<void> {
  const storage = readStorageRule(rules.storagePath);
  checkPrivateRoot(root, storage, deps.env ?? process.env);
  await checkDisk(root, estimateBytes(takes, rules.takes), storage, deps.freeBytes);
}

async function preflightDevices(devices: Devices, speakers: string): Promise<void> {
  if (await devices.onBattery()) throw new Error("the Mac is on battery; rig run needs mains power");
  const output = await devices.defaultOutput();
  if (output !== speakers) throw new Error(`default output is ${output ?? "unknown"}, not ${speakers}`);
}

async function setVolume(devices: Devices, volume: number): Promise<void> {
  await devices.setVolume(volume);
  const read = await devices.readVolume();
  if (read !== volume) throw new Error(`set the output volume to ${volume} but it reads back ${read}`);
}

const probeArgs = (condition: Condition, rule: TakesRule): string[] =>
  ["run", "--vp", condition === "vp" ? "on" : "bypass", "--ducking", rule.probe.ducking, "--buffer", String(rule.probe.buffer)];

interface TakeContext {
  session: ProbeSession;
  devices: Devices;
  clips: ClipSource;
  rule: TakesRule;
  mic: string;
  speakers: string;
  runDir: string;
  now: () => bigint;
  detector: DetectorFactory;
}

const samplesOf = (ms: number): number => Math.round((ms * PROBE_RATE) / 1000);

/** Records one take. A probe that exits or stalls fails it, and its sox processes are stopped however it ends. */
async function runTake(take: Take, ctx: TakeContext): Promise<string[]> {
  const { session, rule } = ctx;
  const dir = join(ctx.runDir, take.id);
  await mkdir(dir, { recursive: true });
  const pcm = take.replyId === undefined ? new Float32Array(samplesOf(take.replyMs)) : await ctx.clips.pcm48k(take.replyId);
  const recorder = new TakeRecorder(take, dir, ctx.now);
  const players: Running[] = [];
  const deadlineMs = takeMs(take, rule) + TAKE_GRACE_MS;
  const deadline = setTimeout(() => session.fail(new Error(`take ${take.id} did not finish within ${Math.round(deadlineMs)} ms`)), deadlineMs);
  try {
    await playTake(take, pcm, { ...ctx, recorder, players });
  } finally {
    clearTimeout(deadline);
    session.finish();
    for (const player of players) player.stop();
  }
  await Promise.all(players.map((player) => player.done.catch(() => null)));
  return (await recorder.write()).void;
}

interface PlayContext extends TakeContext {
  recorder: TakeRecorder;
  /** The sox processes the take has started, for `runTake` to stop. */
  players: Running[];
}

function track(player: Running, ctx: PlayContext): Running {
  // A sox that cannot start rejects mid-take, before anything awaits it.
  player.done.catch(() => undefined);
  ctx.players.push(player);
  return player;
}

/** Chirp, reply (with the owner clip at its onset), chirp; the recorder keeps the span between the two chirps. */
async function playTake(take: Take, pcm: Float32Array, ctx: PlayContext): Promise<void> {
  const { session, rule, recorder } = ctx;
  // An owner-only take is the near-end reference: a detector stop would cut it short of the clip's end.
  session.begin(recorder, take.type === "ownerOnly" ? neverActs(take) : ctx.detector(take));
  track(ctx.devices.startWitness(join(recorder.dir, TAKE_WITNESS), ctx.mic), ctx);
  const startChirp = session.waitForEvent("chirp");
  session.send({ type: "chirp", amp: rule.chirp.amp }, "start chirp");
  await session.renderPast(Number((await startChirp).idx) + CHIRP_SAMPLES + samplesOf(rule.chirp.gapMs));
  const started = session.waitForEvent("replyStart", take.id);
  const ended = session.waitForEvent("replyEnd", take.id);
  session.send({ type: "play", id: take.id, pcm }, "reply");
  if (take.ownerId !== undefined) await startOwner(take, take.ownerId, Number((await started).idx), ctx);
  await session.renderPast(Number((await ended).idx) + samplesOf(rule.chirp.gapMs));
  recorder.ending();
  session.send({ type: "chirp", amp: rule.chirp.amp }, "end chirp");
  await session.recorded(recorder);
}

async function startOwner(take: Take, ownerId: string, replyIdx: number, ctx: PlayContext): Promise<void> {
  const renIdx = await ctx.session.renderPast(replyIdx + samplesOf(take.onsetMs!));
  const player = track(ctx.devices.playOwner(ctx.clips.file(ownerId), ctx.speakers), ctx);
  ctx.recorder.note("owner", { clip: ownerId, renIdx, hrtimeNs: String(ctx.now()), pid: player.pid ?? null });
}

const runId = (date: Date, opts: RunOptions): string => `${date.toISOString().replace(/[:.]/g, "-")}-${opts.condition}-${opts.volume}`;

async function rigRun(opts: RunOptions, deps: RunDeps): Promise<void> {
  const env = deps.env ?? process.env;
  const rule = readTakesRule(opts.takesRule);
  const volumes = readRule(opts.volumesRule ?? join(PACKAGE_DIR, "rig", "volumes.json"), VolumesRule);
  const volume = volumes.rows.find((r) => r.id === opts.volume);
  if (!volume) throw new Error(`no volume row ${opts.volume}; rows: ${volumes.rows.map((r) => r.id).join(", ")}`);
  const clips = deps.clips ?? corpusClips(env);
  const vad = vadRow(readBargeRule(opts.bargeRule), opts.vad).id;
  const scheduled = scheduleTakes(rule, clips.catalogue(), { row: opts.takes, volume: opts.volume, condition: opts.condition, seed: opts.seed });
  const takes = scheduled.map((take) => ({ ...take, vad }));
  const root = privateRoot({ env });
  await preflightStorage(root, takes, { takes: rule, storagePath: opts.storageRule }, deps);
  const devices = deps.devices ?? macDevices();
  const speakers = opts.speakers ?? volumes.speakers;
  await preflightDevices(devices, speakers);
  const runDir = join(root, "rig", runId((deps.date ?? (() => new Date()))(), opts));
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "takes.json"), `${JSON.stringify({ seed: opts.seed ?? rule.seed, row: opts.takes, volume, condition: opts.condition, vad, takes }, null, 2)}\n`);
  const before = await devices.readVolume();
  try {
    await setVolume(devices, volume.volume);
    await recordTakes(takes, { opts, rule, devices, clips, runDir, mic: opts.mic ?? volumes.mic, speakers }, deps);
  } finally {
    await devices.setVolume(before);
  }
}

interface RecordContext {
  opts: RunOptions;
  rule: TakesRule;
  devices: Devices;
  clips: ClipSource;
  runDir: string;
  mic: string;
  speakers: string;
}

async function recordTakes(takes: readonly Take[], rc: RecordContext, deps: RunDeps): Promise<void> {
  const client = startProbe(deps.spawnProbe ?? spawnPiped, rc.opts.probe, probeArgs(rc.opts.condition, rc.rule));
  const awake = client.pid === undefined ? undefined : rc.devices.keepAwake(client.pid);
  const canceller = rc.opts.condition === "aec3" ? await aec3({ factory: deps.aec3Factory }) : undefined;
  const session = new ProbeSession(client, rc.rule.actuation, canceller);
  const pumping = session.pump();
  const now = deps.now ?? (() => process.hrtime.bigint());
  const ctx: TakeContext = { session, devices: rc.devices, clips: rc.clips, rule: rc.rule, mic: rc.mic, speakers: rc.speakers, runDir: rc.runDir, now, detector: deps.detector ?? neverActs };
  try {
    for (const take of takes) {
      const reasons = await runTake(take, ctx);
      deps.write(`${take.id}: ${reasons.length === 0 ? "ok" : `void (${reasons.join("; ")})`}`);
    }
  } finally {
    await client.close();
    await pumping;
    awake?.stop();
    canceller?.free();
  }
  deps.write(`rig run: ${takes.length} takes in ${rc.runDir}`);
}

export function addRunCommand(rig: Command, deps: RunDeps): void {
  rig
    .command("run")
    .description("Play replies through the audio probe with a simulated owner, recording each take under the private root")
    .requiredOption("--condition <condition>", `echo condition: ${CONDITIONS.join(", ")}`)
    .requiredOption("--volume <row>", "a row id of rig/volumes.json")
    .requiredOption("--probe <path>", "the audio probe binary")
    .option("--takes <row>", "a row id of rig/takes.json", "smoke")
    .option("--vad <row>", "the detector's VAD row of rig/bargein.json, recorded in every take (default: the rule file's)")
    .option("--mic <name>", "witness microphone device name (default: the rule file's placeholder)")
    .option("--speakers <name>", "output device name the default output must match (default: the rule file's placeholder)")
    .option("--seed <n>", "take list seed (default: the rule file's)", (v) => Number.parseInt(v, 10))
    .option("--takes-rule <file>", "takes rule file")
    .option("--volumes-rule <file>", "volumes rule file")
    .option("--storage-rule <file>", "storage rule file")
    .option("--barge-rule <file>", "barge-in rule file, for the VAD rows")
    .action((opts: RunOptions) => {
      if (!CONDITIONS.includes(opts.condition)) throw new Error(`--condition is one of ${CONDITIONS.join(", ")}, not ${opts.condition}`);
      return rigRun(opts, deps);
    });
}
