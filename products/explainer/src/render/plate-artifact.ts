import { existsSync } from "node:fs";
import { z } from "zod";
import { canonicalJson } from "../eval-store.js";
import type { ArtifactStore } from "../workflow/artifacts.js";
import type { RenderPlate } from "./plate-track.js";

const Sha = z.string().regex(/^[0-9a-f]{64}$/);

/** A run's plate as stored: the same shape as `RenderPlate` with each video's sha for its path, so new bytes are a new render key. */
const PlateArtifactSchema = z.union([z.strictObject({ video: Sha }), z.strictObject({ beats: z.record(z.string().min(1), Sha) })]);
type PlateArtifact = z.infer<typeof PlateArtifactSchema>;

const mapFiles = (beats: Readonly<Record<string, string>>, to: (file: string) => string): Record<string, string> =>
  Object.fromEntries(Object.entries(beats).map(([id, file]) => [id, to(file)]));

/** Stores each plate video and the document that names them by sha; returns the document's sha, the run's `plate` artifact. */
export function storePlate(plate: RenderPlate, store: Pick<ArtifactStore, "putFile" | "putText">): string {
  const from = { runId: "input", stage: "input" };
  const put = (file: string): string => {
    if (!existsSync(file)) throw new Error(`plate video ${file} does not exist`);
    return store.putFile(file, "plate/video", from);
  };
  const stored: PlateArtifact = "video" in plate ? { video: put(plate.video) } : { beats: mapFiles(plate.beats, put) };
  return store.putText(canonicalJson(stored), "plate", from);
}

/** The plate a stored document names, as paths into the store. */
export function readPlate(sha: string, store: Pick<ArtifactStore, "path" | "readText">): RenderPlate {
  const stored = PlateArtifactSchema.parse(JSON.parse(store.readText(sha)));
  return "video" in stored ? { video: store.path(stored.video) } : { beats: mapFiles(stored.beats, (video) => store.path(video)) };
}
