import { join } from "node:path";
import type { Clip } from "@titan-design/media-replay";
import { download, type ImportDeps } from "./import-common.js";
import { importLibriSpeech } from "./import-librispeech.js";
import type { LibriSpeechSpec } from "./import-spec.js";

/** Utterance ids in an archive listing: every `LibriSpeech/<split>/<speaker>/<chapter>/<id>.flac`, sorted. */
export function listedUtterances(listing: string, split: string): string[] {
  const pattern = new RegExp(`^LibriSpeech/${split}/\\d+/\\d+/(\\d+-\\d+-\\d+)\\.flac$`);
  return listing
    .split("\n")
    .map((line) => pattern.exec(line.trim())?.[1])
    .filter((id): id is string => id !== undefined)
    .sort();
}

/**
 * The `whole` sets: every utterance an archive holds, found by listing it, then imported by the LibriSpeech importer
 * as an ordinary pick. The listing must hold exactly the count public.json records.
 */
export async function importLibriSpeechWhole(spec: LibriSpeechSpec, deps: ImportDeps): Promise<{ clips: Clip[]; sets: string[] }> {
  const clips: Clip[] = [];
  for (const [set, whole] of Object.entries(spec.whole ?? {})) {
    const archive = spec.archives[whole.archive];
    if (!archive) throw new Error(`librispeech set ${set} names unknown archive ${whole.archive}`);
    const path = join(deps.root, "raw", "librispeech", `${whole.archive}.tar.gz`);
    await download(deps, archive.url, path, archive.bytes);
    const ids = listedUtterances((await deps.run("tar", ["-tzf", path])).stdout, whole.archive);
    if (ids.length !== whole.utterances) throw new Error(`${set}: ${whole.archive} lists ${ids.length} utterances, public.json expects ${whole.utterances}`);
    const pick = { archive: whole.archive, addressed: whole.addressed, utterances: ids };
    clips.push(...(await importLibriSpeech({ ...spec, sets: { [set]: pick } }, deps)));
  }
  return { clips, sets: Object.keys(spec.whole ?? {}) };
}
