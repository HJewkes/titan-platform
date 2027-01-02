import { cappedRow, writingGatePolicy } from "@titan-design/prose";
import type { L0Check } from "./eval-l0.js";
import { termPosition } from "./lint-terms.js";
import { gateL0Row } from "./lint-writing-gate.js";
import type { ScriptBeat } from "./script-schema.js";

/** Planned seconds from the start of the script to the start of each beat. */
function beatStartsS(beats: readonly ScriptBeat[]): Map<string, number> {
  let elapsed = 0;
  return new Map(beats.map((beat) => {
    const start = elapsed;
    elapsed += beat.plannedS;
    return [beat.id, start];
  }));
}

/** A term's planned seconds from its chapter's start to its first spoken word, or undefined when no beat speaks it. */
function motivationS(beats: readonly ScriptBeat[], starts: ReadonlyMap<string, number>, term: string): number | undefined {
  for (const beat of beats) {
    const found = termPosition(beat.spoken, term);
    if (!found) continue;
    const chapterStart = starts.get(beats.find((other) => other.chapter === beat.chapter)!.id)!;
    return starts.get(beat.id)! + (found.part / found.parts) * beat.plannedS - chapterStart;
  }
  return undefined;
}

/**
 * hallmark:motivated-before-named (TP-6350): the count of declared new_terms first spoken before `minS` planned seconds
 * of their chapter have passed, so the why comes before the name. A term no beat speaks is left to the other term rows.
 */
export const termMotivationCheck: L0Check = ({ script }) => {
  const rule = writingGatePolicy().hallmarks["motivated-before-named"];
  const starts = beatStartsS(script.beats);
  const early = script.beats.flatMap((beat) => beat.new_terms.flatMap((term) => {
    const seconds = motivationS(script.beats, starts, term);
    return seconds !== undefined && seconds < rule.minS ? [beat.id] : [];
  }));
  return [gateL0Row(cappedRow("hallmark:motivated-before-named", early.length, rule, early))];
};
