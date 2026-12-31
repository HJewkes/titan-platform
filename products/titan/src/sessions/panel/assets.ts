import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Each file of the page, by its name under the panel's path; the page itself has the empty name. */
export type PanelAssets = ReadonlyMap<string, { type: string; body: Buffer }>;

/** Read once at the start, so no request ever becomes a file path. */
export function readPanelAssets(dir: string): PanelAssets {
  const asset = (file: string, type: string) => ({ type: `${type}; charset=utf-8`, body: readFileSync(join(dir, file)) });
  return new Map([
    ["", asset("index.html", "text/html")],
    ["panel.css", asset("panel.css", "text/css")],
    ["panel.js", asset("panel.js", "text/javascript")],
  ]);
}
