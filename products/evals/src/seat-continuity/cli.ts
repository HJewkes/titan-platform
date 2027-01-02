import { Command, CommanderError, InvalidArgumentError } from "commander";
import { buildCuts, type CutOptions } from "./cuts.js";

const count = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InvalidArgumentError("expected a whole number");
  return parsed;
};

function cutsCommand(onResult: (code: number) => void): Command {
  return new Command("cuts")
    .description("Build private cut points and answer keys from recorded seats: transcript copies that end at the cut, yes/no questions with support, and a manifest")
    .requiredOption("--events <path>", "agent-chat's events.db, opened with mode=ro")
    .requiredOption("--factory <path>", "factory.sqlite3, opened with mode=ro")
    .requiredOption("--profiles-root <dir>", "the directory whose session transcripts are searched")
    .requiredOption("--out <dir>", "an empty dir outside every git work tree")
    .option("--model <id>", "keep only cuts whose last reply came from this model", "claude-opus-5-5")
    .option("--large-model <id>", "the same for the large set (default: --model)")
    .option("--seat-cuts <n>", "cuts at real teleports between 200k and 340k", count, 24)
    .option("--large-cuts <n>", "cuts at real compactions at 360k or more", count, 12)
    .option("--per-seat <n>", "most cuts one seat may give a set", count, 6)
    .option("--min-questions <n>", "skip a cut with fewer supported questions", count, 6)
    .option("--seed <text>", "seeds which questions are drawn", "seat-continuity")
    .exitOverride()
    .action(async (options: CutOptions) => {
      try {
        const { cuts, sources, ...summary } = await buildCuts(options);
        console.error(JSON.stringify({ ...summary, cuts: cuts.length, sources: sources.length }));
        onResult(0);
      } catch (error) {
        if (error instanceof CommanderError) throw error;
        console.error(`seat-continuity cuts: ${error instanceof Error ? error.message : String(error)}`);
        onResult(1);
      }
    });
}

export function seatContinuityCommand(onResult: (code: number) => void): Command {
  return new Command("seat-continuity").description("The compaction against teleport experiment").addCommand(cutsCommand(onResult)).exitOverride();
}
