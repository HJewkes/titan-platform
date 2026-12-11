import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Clip } from "@titan-design/media-replay";
import { audioRow, download, wavArgs, type ImportDeps } from "./import-common.js";
import { assertNotBlocked, clipLicence, type LibriSpeechSpec } from "./import-spec.js";

export interface Utterance {
  id: string;
  speaker: string;
  chapter: string;
  transcript: string;
}

/** Splits `<speaker>-<chapter>-<utterance>` into its parts; the id carries two dashes, never more. */
export function parseUtteranceId(id: string): { speaker: string; chapter: string; utterance: string } {
  const match = /^(\d+)-(\d+)-(\d+)$/.exec(id);
  if (!match) throw new Error(`not a LibriSpeech utterance id: ${id}`);
  return { speaker: match[1]!, chapter: match[2]!, utterance: match[3]! };
}

/** One `*.trans.txt` file: each line is an utterance id, one space, then the transcript. */
export function parseTranscripts(text: string): Map<string, Utterance> {
  const utterances = new Map<string, Utterance>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const space = trimmed.indexOf(" ");
    if (space < 0) throw new Error(`transcript line without text: ${trimmed}`);
    const id = trimmed.slice(0, space);
    const { speaker, chapter } = parseUtteranceId(id);
    utterances.set(id, { id, speaker, chapter, transcript: trimmed.slice(space + 1).trim() });
  }
  return utterances;
}

/** Archive member paths, relative to the archive root, for an utterance's audio and its chapter transcript. */
export function memberPaths(split: string, id: string): { flac: string; transcript: string } {
  const { speaker, chapter } = parseUtteranceId(id);
  const dir = `LibriSpeech/${split}/${speaker}/${chapter}`;
  return { flac: `${dir}/${id}.flac`, transcript: `${dir}/${speaker}-${chapter}.trans.txt` };
}

/** Extracts only the picked utterances and their chapters' transcripts. */
async function extractPicks(deps: ImportDeps, archive: string, split: string, ids: readonly string[], into: string): Promise<void> {
  const members = new Set(ids.flatMap((id) => Object.values(memberPaths(split, id))));
  await rm(into, { recursive: true, force: true });
  await mkdir(into, { recursive: true });
  await deps.run("tar", ["-xzf", archive, "-C", into, ...[...members].sort()]);
}

async function readUtterance(dir: string, split: string, id: string): Promise<Utterance> {
  const { transcript } = memberPaths(split, id);
  const utterance = parseTranscripts(await readFile(join(dir, transcript), "utf8")).get(id);
  if (!utterance) throw new Error(`${id}: not in ${transcript}`);
  return utterance;
}

interface SetPick {
  set: string;
  split: string;
  addressed?: boolean | undefined;
  ids: readonly string[];
}

async function importSet(deps: ImportDeps, spec: LibriSpeechSpec, pick: SetPick, extracted: string): Promise<Clip[]> {
  const archive = spec.archives[pick.split]!;
  const rows: Clip[] = [];
  for (const id of pick.ids) {
    const utterance = await readUtterance(extracted, pick.split, id);
    const wav = join(extracted, `${id}.wav`);
    await deps.run("ffmpeg", wavArgs([join(extracted, memberPaths(pick.split, id).flac)], wav));
    const source = { type: "public" as const, url: archive.url, upstreamId: `${pick.split}/${id}`, retrieved: deps.today };
    const labels = { transcript: utterance.transcript, speaker: utterance.speaker, ...(pick.addressed === undefined ? {} : { addressed: pick.addressed }) };
    rows.push(await audioRow(deps.root, wav, { id: `${pick.set}/${id}`, set: pick.set, source, licence: clipLicence(spec.licence), labels }));
  }
  return rows;
}

/**
 * Downloads each archive into `<root>/raw/librispeech/` (kept: they are small and re-imports need them), extracts the
 * picked utterances, converts flac to 16 kHz WAV and returns one row per utterance.
 */
export async function importLibriSpeech(spec: LibriSpeechSpec, deps: ImportDeps): Promise<Clip[]> {
  assertNotBlocked("librispeech", spec);
  const raw = join(deps.root, "raw", "librispeech");
  const rows: Clip[] = [];
  for (const [set, { archive: split, addressed, utterances }] of Object.entries(spec.sets)) {
    const archive = spec.archives[split];
    if (!archive) throw new Error(`librispeech set ${set} names unknown archive ${split}`);
    const path = join(raw, `${split}.tar.gz`);
    await download(deps, archive.url, path, archive.bytes);
    const extracted = join(raw, `extract-${split}`);
    await extractPicks(deps, path, split, utterances, extracted);
    rows.push(...(await importSet(deps, spec, { set, split, addressed, ids: utterances }, extracted)));
    await rm(extracted, { recursive: true, force: true });
    deps.log?.(`${set}: ${utterances.length} clips from ${split}`);
  }
  return rows;
}
