import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeWav } from "@titan-design/speech-tts";
import { plainText } from "@titan-design/speech-vet";
import type { CommandRunner } from "./command.js";
import type { SpeechStep } from "./speech.js";
import { packageVersions } from "./versions.js";

/** `say`'s default rate in words per minute, so a voice's `speed` scales it. */
const SAY_DEFAULT_WPM = 175;

interface SayStepOptions {
  run: CommandRunner;
  platform?: NodeJS.Platform;
}

/**
 * A macOS system voice through `say`, written straight to int16 WAV at the asked rate. `say` reads no phoneme markup,
 * so a `[word](/phonemes/)` override is spoken as the bare word.
 */
export function saySpeechStep(options: SayStepOptions): SpeechStep {
  const platform = options.platform ?? process.platform;
  let osVersion: Promise<string> | undefined;
  return {
    engine: "say",
    skipReason: () => (platform === "darwin" ? undefined : "not macOS"),
    speak: (text, voice, rate) => speakToWav(options.run, plainText(text), { voice: voice.id, speed: voice.speed, rate }),
    async tools() {
      osVersion ??= options.run("sw_vers", ["-productVersion"]).then(({ stdout }) => stdout.trim());
      return { say: `macOS ${await osVersion}`, ...packageVersions(["@titan-design/speech-tts", "@titan-design/speech-vet"]) };
    },
  };
}

async function speakToWav(run: CommandRunner, text: string, opts: { voice: string; speed: number; rate: number }): Promise<Float32Array> {
  const dir = await mkdtemp(join(tmpdir(), "perception-say-"));
  try {
    const out = join(dir, "say.wav");
    const wpm = opts.speed === 1 ? [] : ["-r", String(Math.round(SAY_DEFAULT_WPM * opts.speed))];
    await run("say", ["-v", opts.voice, ...wpm, "--file-format=WAVE", `--data-format=LEI16@${opts.rate}`, "-o", out, text]);
    const audio = decodeWav(await readFile(out));
    if (audio.sampleRate !== opts.rate) throw new Error(`say wrote ${audio.sampleRate} Hz, expected ${opts.rate}`);
    return audio.samples;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
