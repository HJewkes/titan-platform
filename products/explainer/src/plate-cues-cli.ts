import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Command, CommanderError } from "commander";
import { canonicalJson } from "./eval-store.js";
import { compileTimeline } from "./render/compile-timeline.js";
import { checkPlateDurations, checkPlateLog, PLATE_TOLERANCE_S, PlateLogSchema, plateCues, type PlateDurations } from "./render/plate-cues.js";
import { plateFromFlags, type PlateFlags } from "./render/plate-option.js";
import type { RenderPlate } from "./render/plate-track.js";
import { StoryboardSchema } from "./storyboard.js";
import { ffmpegMedia } from "./workflow/sheets-stage.js";

interface PlateCuesFlags extends PlateFlags {
  audio?: string;
  out: string;
  check?: string;
}

interface PlateCuesCliDeps {
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** A video's length in seconds; ffprobe by default. */
  durationS?: (file: string) => Promise<number>;
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

async function plateDurations(plate: RenderPlate, durationS: (file: string) => Promise<number>): Promise<PlateDurations> {
  if ("video" in plate) return { video: await durationS(plate.video) };
  const entries = await Promise.all(Object.entries(plate.beats).map(async ([id, file]) => [id, await durationS(file)] as const));
  return { beats: Object.fromEntries(entries) };
}

async function runPlateCues(beatsFile: string, flags: PlateCuesFlags, err: (text: string) => void, durationS: (file: string) => Promise<number>): Promise<number> {
  if (!flags.audio) {
    err("plate-cues: --audio is required, since cues need voiced words\n");
    return 1;
  }
  const board = StoryboardSchema.parse(readJson(beatsFile));
  const cues = plateCues(compileTimeline(board, readJson(path.join(flags.audio, "words.json"))));
  mkdirSync(path.dirname(flags.out), { recursive: true });
  writeFileSync(flags.out, `${canonicalJson(cues)}\n`);
  const plate = plateFromFlags(flags);
  const problems = [
    ...(flags.check ? checkPlateLog(cues, PlateLogSchema.parse(readJson(flags.check)), PLATE_TOLERANCE_S) : []),
    ...(plate ? checkPlateDurations(cues, await plateDurations(plate, durationS), PLATE_TOLERANCE_S) : []),
  ];
  for (const problem of problems) err(`plate-cues: ${problem}\n`);
  return problems.length > 0 ? 1 : 0;
}

/**
 * `explainer plate-cues <beats.json> --audio <dir> --out <file> [--check <plate-log.json>] [--plate <video> | --plate-beats <map.json>]`:
 * exit 0 on success, 1 on drift, a short plate or a missing --audio, 2 on usage.
 */
export async function runPlateCuesCli(argv: readonly string[], deps: PlateCuesCliDeps = {}): Promise<number> {
  const out = deps.out ?? ((text: string) => process.stdout.write(text));
  const err = deps.err ?? ((text: string) => process.stderr.write(text));
  const durationS = deps.durationS ?? ((file: string) => ffmpegMedia().durationS(file));
  let code = 0;
  const command = new Command("plate-cues")
    .description("Export each beat's cue seconds for plate authors, and check a plate log and the plates' lengths against them")
    .argument("<beats.json>", "the storyboard")
    .requiredOption("--out <file>", "where explainer.plate-cues/v1 goes")
    .option("--audio <dir>", "narration bundle v1 (words.json); required, since cues need voiced words")
    .option("--check <plate-log.json>", "a log of [{beat, cue, atS}] to hold to the exported cues, within one frame")
    .option("--plate <video>", "a whole-video plate to hold to every beat's end and cue")
    .option("--plate-beats <map.json>", "a JSON map of beat id to plate video, each held to its own beat's end and cues")
    .exitOverride()
    .configureOutput({ writeOut: out, writeErr: err })
    .action(async (beatsFile: string, flags: PlateCuesFlags) => {
      code = await runPlateCues(beatsFile, flags, err, durationS);
    });
  const program = new Command("explainer").enablePositionalOptions().exitOverride().configureOutput({ writeOut: out, writeErr: err }).addCommand(command);
  try {
    await program.parseAsync([...argv], { from: "user" });
    return code;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    err(`plate-cues: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
