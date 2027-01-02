import { writingGateRows, type GateRow } from "@titan-design/prose";
import type { L0Check, L0Result } from "./eval-l0.js";
import { ruleRow } from "./lint-text.js";

const SHORT_REGISTER_ID = "writing:short-register";

/** A gate row as an L0 row: report-only becomes a passing warning, since L0 knows only errors and warnings. */
export const gateL0Row = (row: GateRow): L0Result =>
  ruleRow(row.id, { value: row.value ?? 0, threshold: row.threshold, pass: row.pass, beats: row.beats, mode: "heuristic", severity: row.severity === "error" ? "error" : "warning" });

/** Q-V16: a script in the short register (short sentence mean and no long sentences) fails L0. */
export const writingGateCheck: L0Check = ({ script }) => writingGateRows(script.beats).filter((row) => row.id === SHORT_REGISTER_ID).map(gateL0Row);
