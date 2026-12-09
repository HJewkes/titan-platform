import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { RenderPlate } from "./plate-track.js";

/** The CLI flags that name a plate: one video for the whole render, or a JSON map of beat id to video. */
export interface PlateFlags {
  plate?: string;
  plateBeats?: string;
}

const PlateMapSchema = z.record(z.string().min(1), z.string().min(1));

/** The plate `--plate <video>` or `--plate-beats <map.json>` names, if any; a map's paths resolve against the map's own dir. */
export function plateFromFlags({ plate, plateBeats }: PlateFlags): RenderPlate | undefined {
  if (plate !== undefined && plateBeats !== undefined) throw new Error("--plate and --plate-beats are exclusive: pass one");
  if (plate !== undefined) return { video: path.resolve(plate) };
  if (plateBeats === undefined) return undefined;
  const map = PlateMapSchema.parse(JSON.parse(readFileSync(plateBeats, "utf8")));
  const dir = path.dirname(path.resolve(plateBeats));
  return { beats: Object.fromEntries(Object.entries(map).map(([id, file]) => [id, path.resolve(dir, file)])) };
}
