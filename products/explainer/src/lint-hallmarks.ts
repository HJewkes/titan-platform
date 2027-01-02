import { cappedRow, textHallmarkRows, writingGatePolicy, type GateRow, type HallmarkBeat, type WritingGatePolicy } from "@titan-design/prose";
import type { L0Check } from "./eval-l0.js";
import { termPosition } from "./lint-terms.js";
import { gateL0Row } from "./lint-writing-gate.js";

/** A term a beat declares in new_terms after an earlier beat already speaks it. */
interface EarlyTerm {
  term: string;
  spokenIn: string;
  declaredIn: string;
}

/** Every term spoken before the beat that declares it; compares script positions, never ids. */
export function earlyTerms(beats: readonly HallmarkBeat[]): EarlyTerm[] {
  return beats.flatMap((beat, at) => (beat.new_terms ?? []).flatMap((term) => {
    const first = beats.findIndex((other) => termPosition(other.spoken, term) !== undefined);
    return first !== -1 && first < at ? [{ term, spokenIn: beats[first]!.id, declaredIn: beat.id }] : [];
  }));
}

function namedBeforeDefinedRow(beats: readonly HallmarkBeat[], rule: WritingGatePolicy["hallmarks"]["named-before-defined"]): GateRow {
  const early = earlyTerms(beats);
  return cappedRow("hallmark:named-before-defined", early.length, rule, early.map((found) => found.spokenIn));
}

/** Q-V17 and Q-V18: the deterministic hallmarks of machine-drafted explainer prose (TP-5721), one row each. */
export const hallmarkCheck: L0Check = ({ script }) => {
  const policy = writingGatePolicy();
  return [...textHallmarkRows(script.beats, policy), namedBeforeDefinedRow(script.beats, policy.hallmarks["named-before-defined"])].map(gateL0Row);
};
