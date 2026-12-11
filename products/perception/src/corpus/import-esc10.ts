import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Clip } from "@titan-design/media-replay";
import { audioRow, download, wavArgs, type ImportDeps } from "./import-common.js";
import { bedLabels } from "./import-demand.js";
import { assertNotBlocked, clipLicence, type Esc10Spec } from "./import-spec.js";

const rawUrl = (spec: Esc10Spec, path: string): string => `https://raw.githubusercontent.com/${spec.repo}/${spec.revision}/${path}`;

/** `1-116765-A-41.wav` is listed in the LICENSE file as `[1-116765-A.ogg]`: the class number is dropped. */
const licenceKey = (file: string): string => file.replace(/-\d+\.wav$/, "");

/** The freesound source URL of each clip, from the attribution lines of the dataset's LICENSE file. */
export function clipSources(licenceText: string): Map<string, string> {
  const sources = new Map<string, string>();
  for (const match of licenceText.matchAll(/^- \[([^\]]+)\.ogg\]: clip derived from .*\((https?:\/\/[^)\s]+)\) by /gm)) {
    sources.set(match[1]!, match[2]!);
  }
  return sources;
}

function attribution(spec: Esc10Spec, files: readonly string[], sources: ReadonlyMap<string, string>): string {
  const urls = files.map((file) => {
    const url = sources.get(licenceKey(file));
    if (!url) throw new Error(`ESC-50 LICENSE has no attribution line for ${file}`);
    return url;
  });
  return `${spec.licence.attribution}; clips derived from ${urls.join(", ")}`;
}

async function importClass(spec: Esc10Spec, deps: ImportDeps, noiseClass: string, raw: string, sources: ReadonlyMap<string, string>): Promise<Clip> {
  const files = spec.classes[noiseClass]!;
  const inputs = files.map((file) => join(raw, file));
  for (const [i, file] of files.entries()) await download(deps, rawUrl(spec, `audio/${file}`), inputs[i]!);
  const wav = join(raw, `${noiseClass}-bed.wav`);
  const concat = ["-filter_complex", `${files.map((_, i) => `[${i}:a]`).join("")}concat=n=${files.length}:v=0:a=1`, "-t", String(spec.seconds)];
  await deps.run("ffmpeg", wavArgs(inputs, wav, concat));
  const id = `${spec.set}/${noiseClass}`;
  const source = { type: "public" as const, url: `https://github.com/${spec.repo}`, upstreamId: files.join(","), revision: spec.revision, retrieved: deps.today };
  const licence = { ...clipLicence(spec.licence), attribution: attribution(spec, files, sources) };
  return audioRow(deps.root, wav, { id, set: spec.set, source, licence, labels: bedLabels(id, noiseClass) });
}

/** One bed per ESC-10 class: the listed 5 s clips joined in order and cut to `seconds`. */
export async function importEsc10(spec: Esc10Spec, deps: ImportDeps): Promise<Clip[]> {
  assertNotBlocked("esc10", spec);
  const raw = join(deps.root, "raw", "esc10");
  await mkdir(raw, { recursive: true });
  await download(deps, rawUrl(spec, "LICENSE"), join(raw, "LICENSE"));
  const sources = clipSources(await readFile(join(raw, "LICENSE"), "utf8"));
  const rows: Clip[] = [];
  for (const noiseClass of Object.keys(spec.classes).sort()) rows.push(await importClass(spec, deps, noiseClass, raw, sources));
  await rm(raw, { recursive: true, force: true });
  deps.log?.(`${spec.set}: ${rows.length} beds`);
  return rows;
}
