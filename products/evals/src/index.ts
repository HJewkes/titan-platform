export {
  CheckSpecSchema,
  EvalCaseSchema,
  SPEC_SCHEMA_VERSIONS,
  ScorecardSchema,
  SuiteSpecSchema,
  UnitSpecSchema,
  TrialRecordSchema,
  VariantSpecSchema,
  parseSpec,
  parseTrialRecord,
} from "./spec/index.js";
export type { CheckSpec, EvalCase, Scorecard, Spec, SpecSchemaVersion, StepSpec, SuiteSpec, TrialRecord, UnitSpec, VariantSpec } from "./spec/index.js";
export { MODEL_ID_PATTERN, SHA256_PATTERN, SPEC_ID_PATTERN } from "./spec/common.js";
export type { SpecParseMode } from "./spec/common.js";
export { CHECK_ROLES, DETERMINISTIC_CHECK_TYPES, EFFICIENCY_METRICS } from "./spec/check.js";
export { CASE_SPLITS } from "./spec/case-suite.js";
export { EFFORT_LEVELS } from "./spec/variant.js";
export {
  caseHash,
  hashCanonical,
  HASH_EXCLUDED_FIELDS,
  judgesHash,
  pinSuitePrompts,
  pinVariantPrompts,
  scorecardKeyHash,
  sha256Hex,
  suiteHash,
  unitHash,
  variantHash,
} from "./hash.js";
export type { ReadPrompt } from "./hash.js";
export { hashSpec, validateSpec } from "./validate.js";
export type { SpecValidation } from "./validate.js";
export { scorecardKeysFor, startTrial } from "./trial.js";
export type { ChampionOf, TrialStart, UnitRef } from "./trial.js";
export { evaluateChecks, trialPassed } from "./checks/engine.js";
export type { CheckResult } from "./checks/engine.js";
export type { CheckContext, FileSet } from "./checks/context.js";
export type { CheckRecord } from "./checks/metric.js";
export { aggregateScorecard, pairedDelta } from "./checks/scorecard.js";
export type { PairedDelta, ScorecardOptions, ScoredTrial } from "./checks/scorecard.js";
export { createTrialHost } from "./trial/host.js";
export type { TrialHost, TrialHostOptions, TrialStartInput, TrialTopology } from "./trial/host.js";
export type { TrialAttempt, TrialCall, TrialCost, TrialOutcome, TrialRunRecord } from "./trial/record.js";
export type { CodeStep, LaunchRequest, TrialLaunch } from "./trial/routes.js";
export { agentRoute } from "./trial/agent-route.js";
export type { AgentLaunch, AgentRouteOptions, TrialSandbox } from "./trial/agent-route.js";
export { runTrials, trialDirs, trialId } from "./trial/run.js";
export type { RunTrialsOptions, TrialDirs, TrialVariant } from "./trial/run.js";
export { scoreMeasurementAudit } from "./measurement-audit.js";
export type { AuditGold, AuditRun, AuditScore, GoldGap, GoldMetric } from "./measurement-audit.js";
export {
  LABEL_MATURITY_DAYS,
  buildCorpus,
  citedPaths,
  citesPath,
  deriveLabel,
  extractCorpus,
  gitClone,
  labelHistogram,
  openFactoryDb,
  readFactoryFacts,
  readOnlyUri,
  transcriptCost,
} from "./corpus/index.js";
export type {
  CorpusLabel,
  CorpusOptions,
  CorpusRow,
  CostOf,
  ExtractDeps,
  FactoryFacts,
  FactoryReader,
  FactoryRegistration,
  FactoryRun,
  GitPort,
  HeadVerdict,
  LabelInput,
  Landing,
  MainCommit,
  OwnerDecision,
  OwnerGateRow,
  RawLabels,
  ReviewCost,
  TranscriptRef,
} from "./corpus/index.js";
export { FAILURE_FIXTURES, SEED_CASES } from "./review-workflow/cases.js";
export { replayCase, replaySuite, type ReplayResult, type ReplayVariant, type ReplayWorld } from "./review-workflow/replay.js";
export type { ReplayExpected, ReplayInput } from "./review-workflow/scenario.js";
export { scoreReplay, type ReplayScore } from "./review-workflow/score.js";
export { compare, reviewScorecard, type AcceptTrack, type Comparison, type ReviewScorecard, type ScorecardCase } from "./review-workflow/scorecard.js";
