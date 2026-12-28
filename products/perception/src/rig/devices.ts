import { spawn } from "node:child_process";
import { z } from "zod";
import type { PipedChild, PipedSpawner } from "./probe.js";

/** A device process the rig started and must stop: the witness recorder, the owner player, the keep-awake. */
export interface Running {
  pid: number | undefined;
  done: Promise<number | null>;
  stop: () => void;
}

/** Everything outside the probe that touches the Mac's audio, power or volume; tests pass fakes for the spawner. */
export interface Devices {
  /** Records `mic` to a 48 kHz mono 16-bit WAV for the whole take, outside any canceller: the scoring clock. */
  startWitness(file: string, mic: string): Running;
  /** Plays a clip as the simulated owner, outside the probe. */
  playOwner(file: string, speakers: string): Running;
  readVolume(): Promise<number>;
  setVolume(volume: number): Promise<void>;
  /** The name of the default output device, or undefined when it cannot be read. */
  defaultOutput(): Promise<string | undefined>;
  onBattery(): Promise<boolean>;
  /** Keeps the Mac awake for as long as `pid` lives. */
  keepAwake(pid: number): Running;
}

export const spawnPiped: PipedSpawner = (command, args) => {
  const child = spawn(command, [...args], { stdio: ["pipe", "pipe", "pipe"] });
  const done = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  return { pid: child.pid, stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, done, kill: () => child.kill("SIGTERM") };
};

function running(child: PipedChild): Running {
  child.stdin.end();
  child.stdout.resume();
  child.stderr.resume();
  return { pid: child.pid, done: child.done, stop: child.kill };
}

/** Runs a command to completion and returns its stdout; a non-zero exit throws with the stderr. */
async function capture(spawner: PipedSpawner, command: string, args: readonly string[]): Promise<string> {
  const child = spawner(command, args);
  child.stdin.end();
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  const code = await child.done;
  if (code !== 0) throw new Error(`${command} exited ${code}: ${Buffer.concat(err).toString("utf8").trim()}`);
  return Buffer.concat(out).toString("utf8");
}

interface ProfilerItem {
  _name?: string;
  coreaudio_default_audio_output_device?: string;
  _items?: ProfilerItem[];
}

const ProfilerItem: z.ZodType<ProfilerItem> = z.lazy(() =>
  z.object({ _name: z.string().optional(), coreaudio_default_audio_output_device: z.string().optional(), _items: z.array(ProfilerItem).optional() }),
);
const ProfilerOutput = z.object({ SPAudioDataType: z.array(ProfilerItem).default([]) });

/** Finds the item flagged as default output anywhere in `system_profiler SPAudioDataType -json` output. */
export function defaultOutputOf(json: string): string | undefined {
  const walk = (items: readonly ProfilerItem[]): string | undefined => {
    for (const item of items) {
      if (item.coreaudio_default_audio_output_device === "spaudio_yes") return item._name;
      const inner = walk(item._items ?? []);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return walk(ProfilerOutput.parse(JSON.parse(json)).SPAudioDataType);
}

export function macDevices(spawner: PipedSpawner = spawnPiped): Devices {
  return {
    startWitness: (file, mic) => running(spawner("sox", ["-q", "-t", "coreaudio", mic, "-r", "48000", "-c", "1", "-b", "16", file])),
    playOwner: (file, speakers) => running(spawner("sox", ["-q", file, "-t", "coreaudio", speakers])),
    readVolume: async () => Number((await capture(spawner, "osascript", ["-e", "output volume of (get volume settings)"])).trim()),
    setVolume: async (volume) => void (await capture(spawner, "osascript", ["-e", `set volume output volume ${volume}`])),
    defaultOutput: async () => defaultOutputOf(await capture(spawner, "system_profiler", ["SPAudioDataType", "-json"])),
    onBattery: async () => (await capture(spawner, "pmset", ["-g", "batt"])).includes("'Battery Power'"),
    keepAwake: (pid) => running(spawner("caffeinate", ["-dimsu", "-w", String(pid)])),
  };
}
