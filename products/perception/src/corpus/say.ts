import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeWav } from "@titan-design/speech-tts";
import { plainText } from "@titan-design/speech-vet";
import type { CommandRunner } from "./command.js";
import { CORPUS_RATE, type SpeechStep } from "./speech.js";
import { packageVersions } from "./versions.js";

/** `say`'s default rate in words per minute, so a voice's `speed` scales it. */
const SAY_DEFAULT_WPM = 175;

interface SayStepOptions {
  run: CommandRunner;
  platform?: NodeJS.Platform;
}

/**
 * A macOS system voice through `say`, written straight to 16 kHz int16 WAV. `say` reads no phoneme markup,
 * so a `[word](/phonemes/)` override is spoken as the bare word.
 */
export function saySpeechStep(options: SayStepOptions): SpeechStep {
  const platform = options.platform ?? process.platform;
  let osVersion: Promise<string> | undefined;
  return {
    engine: "say",
    skipReason: () => (platform === "darwin" ? undefined : "not macOS"),
    speak: (text, voice) => speakToWav(options.run, plainText(text), voice.id, voice.speed),
    async tools() {
      osVersion ??= options.run("sw_vers", ["-productVersion"]).then(({ stdout }) => stdout.trim());
      return { say: `macOS ${await osVersion}`, ...packageVersions(["@titan-design/speech-tts", "@titan-design/speech-vet"]) };
    },
  };
}

async function speakToWav(run: CommandRunner, text: string, voice: string, speed: number): Promise<Float32Array> {
  const dir = await mkdtemp(join(tmpdir(), "perception-say-"));
  try {
    const out = join(dir, "say.wav");
    const rate = speed === 1 ? [] : ["-r", String(Math.round(SAY_DEFAULT_WPM * speed))];
    await run("say", ["-v", voice, ...rate, "--file-format=WAVE", `--data-format=LEI16@${CORPUS_RATE}`, "-o", out, text]);
    const audio = decodeWav(await readFile(out));
    if (audio.sampleRate !== CORPUS_RATE) throw new Error(`say wrote ${audio.sampleRate} Hz, expected ${CORPUS_RATE}`);
    return audio.samples;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
