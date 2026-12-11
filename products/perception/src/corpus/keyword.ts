import type { Labels } from "@titan-design/media-replay";
import { composeKeyword, speakTrimmed } from "./compose.js";
import { audioDraft, audioTools, canonicalJson, sha256Hex, type ClipDraft, type SetItem } from "./draft.js";
import type { SpeechGenerator } from "./generate.js";
import { mixDraft, renderBeds, type Bed } from "./mix.js";
import { seededRandom } from "./noise.js";
import type { CorpusSpec, KeywordLine, KeywordSpec, Voice } from "./spec.js";

const SET = "gen-keyword";
// Keyword mixes draw bed offsets from their own seed range so they never shift the gen-noise grid.
const KEYWORD_SEED_OFFSET = 2000;

/** A carrier with one wake phrase, the bare carrier (always-listening mode), or a near miss. */
interface KeywordScript {
  id: string;
  line: KeywordLine;
  phrase?: string;
  addressed: boolean;
}

interface VoicedClip {
  draft: ClipDraft;
  audio: Float32Array;
}

/** Every carrier once per phrase and once with no phrase, then every near miss. */
export function keywordScripts(keyword: KeywordSpec): KeywordScript[] {
  const carriers = keyword.carriers.flatMap((line) => [
    ...keyword.phrases.map((phrase) => ({ id: `${line.id}/${phrase.replaceAll(" ", "-")}`, line, phrase, addressed: true })),
    { id: `${line.id}/none`, line, addressed: true },
  ]);
  return [...carriers, ...keyword.nearMisses.map((line) => ({ id: line.id, line, addressed: false }))];
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const titled = (phrase: string): string => phrase.split(" ").map(sentence).join(" ");

/** The written line: the phrase as a name, a comma, then the carrier. */
function transcriptOf(script: KeywordScript): string {
  return script.phrase ? `${titled(script.phrase)}, ${script.line.text}` : sentence(script.line.text);
}

/** Voices each phrase and line once per voice, so every variant of a carrier shares the same carrier audio. */
class KeywordVoicer {
  private readonly spoken = new Map<string, Promise<Float32Array>>();

  constructor(
    private readonly spec: CorpusSpec,
    private readonly speech: SpeechGenerator,
  ) {}

  private speak(text: string, voice: Voice): Promise<Float32Array> {
    const key = `${voice.id}\n${text}`;
    let audio = this.spoken.get(key);
    if (!audio) {
      audio = speakTrimmed(this.speech.stepFor(voice), text, voice);
      this.spoken.set(key, audio);
    }
    return audio;
  }

  async clip(id: string, script: KeywordScript, voice: Voice): Promise<VoicedClip> {
    const step = this.speech.stepFor(voice);
    const { gapMs } = this.spec.scripts.keyword;
    const spoken = [...(script.phrase ? [titled(script.phrase)] : []), sentence(script.line.text)];
    const carrier = await this.speak(spoken.at(-1)!, voice);
    const phrase = script.phrase ? await this.speak(spoken[0]!, voice) : undefined;
    const composed = composeKeyword(carrier, phrase, gapMs, this.spec.pauses);
    const events = composed.phrase ? [{ t_us: composed.phrase.t0_us, kind: "keyword", attrs: { phrase: script.phrase, t1_us: composed.phrase.t1_us } }] : [];
    const labels: Labels = { transcript: transcriptOf(script), turns: composed.turns, speaker: voice.id, addressed: script.addressed, events };
    const { leadingMs, trailingMs } = this.spec.pauses;
    const params = { engine: step.engine, voice: voice.id, speed: voice.speed, spoken, leadingMs, gapMs, trailingMs };
    const inputs = [sha256Hex(canonicalJson({ line: script.line, phrase: script.phrase ?? null }))];
    const tools = { ...audioTools(), ...(await step.tools()) };
    const draft = audioDraft({ id, set: SET, recipe: "speech", params, inputs, tools, licence: voice.licence, labels }, composed.audio);
    return { draft, audio: composed.audio };
  }
}

function mixes(id: string, clip: VoicedClip, beds: readonly Bed[], snrDb: number, offsets: readonly number[]): SetItem[] {
  return beds.map((bed, i) => ({ draft: mixDraft(`${id}/${bed.id}/snr${snrDb}`, clip, bed, { set: SET, snrDb, offsetSamples: offsets[i]! }) }));
}

/** Each keyword script in each of the set's voices, then that clip under every noise bed at the keyword SNR. */
export async function* keywordSet(spec: CorpusSpec, speech: SpeechGenerator): AsyncGenerator<SetItem> {
  const beds = renderBeds(spec);
  const { snrDb } = spec.scripts.keyword;
  const random = seededRandom(spec.noise.seed + KEYWORD_SEED_OFFSET);
  const voicer = new KeywordVoicer(spec, speech);
  for (const voice of speech.voices(SET)) {
    const reason = speech.stepFor(voice).skipReason();
    for (const script of keywordScripts(spec.scripts.keyword)) {
      const id = `${SET}/${script.id}/${voice.id}`;
      const offsets = beds.map((bed) => Math.floor(random() * bed.audio.length));
      if (reason) {
        for (const skipped of [id, ...beds.map((bed) => `${id}/${bed.id}/snr${snrDb}`)]) yield { skipped: { id: skipped, reason } };
        continue;
      }
      const clip = await voicer.clip(id, script, voice);
      yield { draft: clip.draft };
      yield* mixes(id, clip, beds, snrDb, offsets);
    }
  }
}
