import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Clip, Labels } from "@titan-design/media-replay";
import { samplesToMicros } from "./compose.js";
import { audioRow, download, wavArgs, wavDurationUs, type ImportDeps } from "./import-common.js";
import { assertNotBlocked, clipLicence, type AmiSpec } from "./import-spec.js";
import { CORPUS_RATE } from "./speech.js";

type TurnLabel = NonNullable<Labels["turns"]>[number];

/** One timed word from a channel's words file, in microseconds from meeting start. */
export interface AmiWord {
  speaker: string;
  t0_us: number;
  t1_us: number;
}

interface SpeechSpan {
  t0_us: number;
  t1_us: number;
  /** Speaker of the span's first word and of the word that ends it. */
  first: string;
  last: string;
}

/** Spoken words from an NXT words file: `<w>` elements with times, punctuation tokens left out. */
export function parseWords(xml: string, speaker: string): AmiWord[] {
  const words: AmiWord[] = [];
  for (const [, attrs] of xml.matchAll(/<w\b([^>]*)>/g)) {
    if (/\bpunc="true"/.test(attrs!)) continue;
    const t0 = /\bstarttime="([\d.]+)"/.exec(attrs!)?.[1];
    const t1 = /\bendtime="([\d.]+)"/.exec(attrs!)?.[1];
    if (t0 === undefined || t1 === undefined) continue;
    words.push({ speaker, t0_us: Math.round(Number(t0) * 1e6), t1_us: Math.round(Number(t1) * 1e6) });
  }
  return words;
}

/** Joins words, across speakers, into spans of speech separated by at least `minGapUs` of silence. */
function speechSpans(words: readonly AmiWord[], minGapUs: number): SpeechSpan[] {
  const spans: SpeechSpan[] = [];
  for (const word of [...words].sort((a, b) => a.t0_us - b.t0_us || a.t1_us - b.t1_us)) {
    const open = spans.at(-1);
    if (open && word.t0_us - open.t1_us < minGapUs) {
      if (word.t1_us >= open.t1_us) Object.assign(open, { t1_us: word.t1_us, last: word.speaker });
      continue;
    }
    spans.push({ t0_us: word.t0_us, t1_us: word.t1_us, first: word.speaker, last: word.speaker });
  }
  return spans;
}

/**
 * Turn labels from word timings: a span ends in a `pause` when the same speaker resumes after the gap, and is
 * `complete` when another speaker takes over or the meeting ends. Gaps shorter than `minGapUs` are not boundaries,
 * so a quick handover or overlap stays inside one span: with no silence there, no detector has a decision to make.
 */
export function labelTurns(words: readonly AmiWord[], minGapUs: number): TurnLabel[] {
  const spans = speechSpans(words, minGapUs);
  return spans.map((span, i) => ({ t0_us: span.t0_us, t1_us: span.t1_us, end: spans[i + 1]?.first === span.last ? "pause" : "complete" }));
}

interface WindowRules {
  windowUs: number;
  leadUs: number;
  maxTailUs: number;
  durationUs: number;
}

/** A cut of the meeting in samples, with its turns relative to the cut's start. */
export interface TurnWindow {
  startSample: number;
  endSample: number;
  turns: TurnLabel[];
}

const toSample = (us: number): number => Math.round((us * CORPUS_RATE) / 1e6);

/** Where a window may end after turn `j`: in the silence before the next turn, at most `maxTailUs` past it. */
function cutAfter(turns: readonly TurnLabel[], j: number, rules: WindowRules): number {
  const next = turns[j + 1];
  return Math.min(next ? next.t0_us - rules.leadUs : rules.durationUs, turns[j]!.t1_us + rules.maxTailUs);
}

/**
 * Windows of whole turns, each at most `windowUs` long (a single longer turn gets a window of its own). A window opens
 * `leadUs` before its first turn and closes in the silence after its last, so every turn end it labels is in it.
 */
export function cutWindows(turns: readonly TurnLabel[], rules: WindowRules): TurnWindow[] {
  const windows: TurnWindow[] = [];
  for (let i = 0; i < turns.length; ) {
    const start = Math.max(0, turns[i]!.t0_us - rules.leadUs);
    let j = i;
    while (j + 1 < turns.length && cutAfter(turns, j + 1, rules) - start <= rules.windowUs) j++;
    const startSample = toSample(start);
    const origin = samplesToMicros(startSample);
    const relative = turns.slice(i, j + 1).map((t) => ({ ...t, t0_us: t.t0_us - origin, t1_us: t.t1_us - origin }));
    windows.push({ startSample, endSample: toSample(cutAfter(turns, j, rules)), turns: relative });
    i = j + 1;
  }
  return windows;
}

/** Every channel's words for one meeting, from the extracted `words/` directory. */
async function readMeetingWords(dir: string, meeting: string): Promise<AmiWord[]> {
  const files = (await readdir(dir)).filter((name) => name.startsWith(`${meeting}.`) && name.endsWith(".words.xml")).sort();
  if (files.length === 0) throw new Error(`${meeting}: no words files in the annotations release`);
  const words: AmiWord[] = [];
  for (const file of files) words.push(...parseWords(await readFile(join(dir, file), "latin1"), file.split(".")[1]!));
  return words;
}

interface Meeting {
  id: string;
  url: string;
  /** The meeting's 16 kHz mix, before it moves into the blob store. */
  wav: string;
  work: string;
}

function rowFields(spec: AmiSpec, deps: ImportDeps, meeting: Meeting, id: string, set: string): Pick<Clip, "id" | "set" | "source" | "licence"> {
  const source = { type: "public" as const, url: meeting.url, upstreamId: id, revision: spec.annotations.release, retrieved: deps.today };
  return { id: `${set}/${id}`, set, source, licence: clipLicence(spec.licence) };
}

async function windowRows(spec: AmiSpec, deps: ImportDeps, meeting: Meeting, words: readonly AmiWord[]): Promise<Clip[]> {
  const rules = { windowUs: spec.windowSeconds * 1e6, leadUs: spec.leadMs * 1000, maxTailUs: spec.maxTailMs * 1000, durationUs: await wavDurationUs(meeting.wav) };
  const rows: Clip[] = [];
  for (const [index, window] of cutWindows(labelTurns(words, spec.minGapMs * 1000), rules).entries()) {
    const name = `w${String(index).padStart(3, "0")}`;
    const out = join(meeting.work, `${name}.wav`);
    await deps.run("ffmpeg", wavArgs([meeting.wav], out, ["-af", `atrim=start_sample=${window.startSample}:end_sample=${window.endSample}`]));
    const labels = { turns: window.turns, addressed: false };
    rows.push(await audioRow(deps.root, out, { ...rowFields(spec, deps, meeting, `${meeting.id}/${name}`, spec.turnsSet), labels }));
  }
  return rows;
}

/** One meeting: its word files, its headset mix as an `ami-meet` row, and its turn windows as `ami-turns` rows. */
async function importMeeting(spec: AmiSpec, deps: ImportDeps, id: string, zip: string): Promise<Clip[]> {
  const raw = join(deps.root, "raw", "ami");
  const work = join(raw, `work-${id}`);
  const meeting = { id, url: spec.mixUrl.replaceAll("{meeting}", id), wav: join(work, `${id}.wav`), work };
  await rm(meeting.work, { recursive: true, force: true });
  await mkdir(meeting.work, { recursive: true });
  await deps.run("unzip", ["-q", "-o", zip, `words/${id}.*.words.xml`, "-d", meeting.work]);
  const words = await readMeetingWords(join(meeting.work, "words"), id);
  const mix = join(raw, `${id}.Mix-Headset.wav`);
  await download(deps, meeting.url, mix);
  await deps.run("ffmpeg", wavArgs([mix], meeting.wav));
  const windows = await windowRows(spec, deps, meeting, words);
  const meet = await audioRow(deps.root, meeting.wav, { ...rowFields(spec, deps, meeting, id, spec.meetSet), labels: { addressed: false } });
  await rm(meeting.work, { recursive: true, force: true });
  deps.log?.(`${id}: 1 ${spec.meetSet} clip, ${windows.length} ${spec.turnsSet} windows`);
  return [meet, ...windows];
}

/**
 * Downloads the annotations release and each meeting's headset mix into `<root>/raw/ami/` (kept: together they are
 * about a hundred megabytes and the mirror is not always up), then writes the whole mixes and their turn windows.
 */
export async function importAmi(spec: AmiSpec, deps: ImportDeps): Promise<Clip[]> {
  assertNotBlocked("ami", spec);
  const zip = join(deps.root, "raw", "ami", `${spec.annotations.release}.zip`);
  await download(deps, spec.annotations.url, zip, spec.annotations.bytes);
  const rows: Clip[] = [];
  for (const meeting of spec.meetings) rows.push(...(await importMeeting(spec, deps, meeting, zip)));
  return rows;
}
