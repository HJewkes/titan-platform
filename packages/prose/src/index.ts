export {
  DEVICE_METRICS, MIN_REGISTER_WORDS, REGISTER_BANDS, REGISTER_MEASURES, REGISTER_METRICS,
  deviceSpans, numberSpans, phraseSpans, sentenceLengths, spokenText, triadSpans,
  type Band, type DeviceMetric, type RegisterMetric, type SpokenText, type TextSpan,
} from "./measures.js";
export { compareFacts, strictSentence, type FactComparison } from "./fact-compare.js";
export { extractFacts, type Fact, type FactKind } from "./facts.js";
export { FLOOR_ONLY_METRICS, WRITING_BANDS, WRITING_MEASURES, WRITING_METRICS, adjacentDelta, type WritingMetric } from "./lint-writing.js";
