import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Clip } from "@titan-design/media-replay";
import { audioRow, download, wavArgs, type ImportDeps } from "./import-common.js";
import { assertNotBlocked, clipLicence, type DemandSpec } from "./import-spec.js";

/** A noise bed's labels: nobody is addressing the device, and the bed names itself as the noise clip. */
export const bedLabels = (id: string, noiseClass: string): Clip["labels"] => ({ addressed: false, noise: { class: noiseClass, clipId: id } });

type Bed = DemandSpec["beds"][number];

async function importBed(spec: DemandSpec, deps: ImportDeps, bed: Bed, raw: string): Promise<Clip> {
  const zipName = `${bed.env}_16k.zip`;
  const url = `${spec.files}/${zipName}/content`;
  const zip = join(raw, zipName);
  await download(deps, url, zip);
  const member = `${bed.env}/${bed.channel}.wav`;
  await deps.run("unzip", ["-o", "-q", zip, member, "-d", raw]);
  await rm(zip);
  const wav = join(raw, `${bed.env}-bed.wav`);
  await deps.run("ffmpeg", wavArgs([join(raw, member)], wav, ["-t", String(spec.seconds)]));
  const id = `${spec.set}/${bed.env.toLowerCase()}`;
  const source = { type: "public" as const, url: spec.record, upstreamId: `${zipName}:${member}`, retrieved: deps.today };
  return audioRow(deps.root, wav, { id, set: spec.set, source, licence: clipLicence(spec.licence), labels: bedLabels(id, bed.class) });
}

/** One bed per environment: the 16 kHz zip, one channel, the first `seconds`. Each zip is deleted once cut. */
export async function importDemand(spec: DemandSpec, deps: ImportDeps): Promise<Clip[]> {
  assertNotBlocked("demand", spec);
  const raw = join(deps.root, "raw", "demand");
  await mkdir(raw, { recursive: true });
  const rows: Clip[] = [];
  for (const bed of spec.beds) rows.push(await importBed(spec, deps, bed, raw));
  await rm(raw, { recursive: true, force: true });
  deps.log?.(`${spec.set}: ${rows.length} beds`);
  return rows;
}
