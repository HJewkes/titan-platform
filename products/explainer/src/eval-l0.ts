import { deriveEvalView, toMapBeats, type EvalBeat } from "./eval-view.js";
import { lintMapBeats, type MapLint, type MapLintRule } from "./map-lints.js";
import { evidenceCheck } from "./lint-evidence.js";
import { whyCheck } from "./lint-why.js";
import type { MapLayout } from "./map-state.js";
import type { ScriptV1 } from "./script-schema.js";
import type { StructureRow } from "./eval-store.js";
import { flowCheck } from "./lint-flow.js";
import { voiceCheck } from "./lint-voice.js";
import { registerCheck } from "./lint-register.js";
import { spokenIdsCheck } from "./spoken-ids.js";
import { spokenDigitsCheck } from "./spoken-numbers.js";
import { spokenTokenCheck } from "./lint-spoken-tokens.js";
import { heteronymCheck } from "./lint-heteronyms.js";
import { ledgerCheck } from "./lint-ledger.js";
import { checksScopedAway, shippedRuleRegistry } from "./rules.js";
import { spineCheck } from "./lint-spine.js";
import { paceCheck } from "./lint-pace.js";
import { assertionCheck, headlineCheck } from "./lint-headline.js";
import { visualKindCheck } from "./lint-visual-kind.js";
import { claimsCheck } from "./lint-claims.js";
import { coverageCheck, reflectionCheck } from "./lint-coverage.js";
import { varietyScriptCheck } from "./variety-lints.js";
import { labelEchoCheck, numbersSpokenCheck } from "./lint-screen.js";
import { frameWordsCheck } from "./lint-frame-words.js";
import { firstMotionCheck, headingWordsCheck } from "./lint-direction.js";
import { cueGapCheck, fillFloorCheck, heldCountCheck } from "./lint-cadence.js";
import { stillStretchCheck } from "./lint-still.js";
import { hallmarkCheck } from "./lint-hallmarks.js";
import { termSpokenShownCheck } from "./lint-terms.js";
import { termMotivationCheck } from "./lint-term-motivation.js";
import { writingGateCheck } from "./lint-writing-gate.js";
import { cameraPathCheck, type CameraPathInput } from "./camera-path.js";
import type { SpineV1 } from "./spine-schema.js";
import type { ScriptTiming } from "./timing.js";

/** One check's verdict before it is keyed to a config, script and registry. */
export type L0Result = Omit<StructureRow, "config_id" | "script_sha" | "rules_sha">;

export interface L0Input {
  script: ScriptV1;
  view: EvalBeat[];
  layout?: MapLayout;
  /** Heard durations from a words.json; without them the pace lints read planned lengths. */
  timing?: ScriptTiming;
  /** The script's story spine; the ledger lints read its item ledger. */
  spine?: SpineV1;
  /** A sampled camera track and the boxes it frames; without one the camera-path rows stay dormant. */
  camera?: CameraPathInput;
}

/** A deterministic check over a script. It reports every rule it owns, passing or not, so a pass is a row too. */
export type L0Check = (input: L0Input) => L0Result[];

const MAP_LINT_SEVERITY: Record<MapLintRule, MapLint["severity"]> = {
  "level-step": "error",
  "new-boxes": "error",
  "full-weight": "error",
  "unknown-id": "error",
  "edge-source": "error",
  "hand-framing": "error",
  "card-per-cue": "error",
  "flow-hops": "error",
  "flow-replay": "error",
  "return-to-map": "warning",
};

/** The map track's lints, one row per rule; it needs the layout, so a run without one skips it. */
export const mapLintCheck: L0Check = ({ script, layout }) => {
  if (!layout) return [];
  const lints = lintMapBeats(toMapBeats(script), layout);
  return Object.entries(MAP_LINT_SEVERITY).map(([rule, severity]) => {
    const beats = [...new Set(lints.filter((lint) => lint.rule === rule).map((lint) => lint.beatId))];
    return { check_id: `map:${rule}`, mode: "tagged", severity, value: beats.length, threshold: 0, pass: beats.length === 0, detail_beats: beats };
  });
};

export const L0_CHECKS: readonly L0Check[] = [
  mapLintCheck, whyCheck, evidenceCheck, voiceCheck, flowCheck, paceCheck, ledgerCheck, spineCheck,
  heteronymCheck, visualKindCheck, registerCheck, spokenDigitsCheck, spokenIdsCheck, spokenTokenCheck, headlineCheck, assertionCheck, claimsCheck, coverageCheck, reflectionCheck,
  varietyScriptCheck,
  numbersSpokenCheck, frameWordsCheck, labelEchoCheck, cueGapCheck, heldCountCheck, fillFloorCheck,
  headingWordsCheck, firstMotionCheck,
  stillStretchCheck,
  writingGateCheck, hallmarkCheck, termSpokenShownCheck, termMotivationCheck,
  cameraPathCheck,
];

/** Every check's rows, less the rows of a rule scoped away from the script (`structures` or `except_profiles` in rules.yaml). */
export function runL0(
  script: ScriptV1, layout?: MapLayout, checks: readonly L0Check[] = L0_CHECKS, timing?: ScriptTiming, spine?: SpineV1, camera?: CameraPathInput,
): L0Result[] {
  const input: L0Input = {
    script, view: deriveEvalView(script, layout),
    ...(layout ? { layout } : {}), ...(timing ? { timing } : {}), ...(spine ? { spine } : {}), ...(camera ? { camera } : {}),
  };
  const outside = checksScopedAway(shippedRuleRegistry(), script);
  return checks.flatMap((check) => check(input)).filter((result) => !outside.has(result.check_id));
}

/** L0 filters on errors only; a warning is recorded but never fails a script. */
export const l0HardPass = (results: readonly L0Result[]): boolean =>
  results.every((result) => result.severity === "warning" || result.pass);

/** The failing check ids, a warning marked so a reader does not take it for a gate. */
export const failedChecks = (results: readonly L0Result[]): string[] =>
  results.filter((r) => !r.pass).map((r) => `${r.check_id}${r.severity === "warning" ? " (warning)" : ""}`);
