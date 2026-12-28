import { latencyStats } from "@titan-design/media-replay";
import type { SetRow } from "../replay/score.js";

interface SpeakerRunMeta {
  machine: string;
  gitSha: string;
  manifestSha256: string;
  hostRole?: string;
}

/** The fields of a `bench speaker` summary the table needs. */
interface SpeakerSummary {
  row: string;
  origin: SetRow["origin"];
  acceptance: number;
  clipIds: readonly string[];
  speakers: readonly { speaker: string; impostors: number }[];
  targetTrials: number;
  impostorTrials: number;
  rejection: number | undefined;
  meanEer: number | undefined;
}

function speakerRow(summary: SpeakerSummary): SetRow {
  const unmeasured = summary.speakers.filter((s) => s.impostors === 0).map((s) => s.speaker);
  return {
    set: summary.row,
    origin: summary.origin,
    clips: summary.clipIds.length,
    earlyCloses: 0,
    pauses: 0,
    latencyMs: latencyStats([]),
    wakesPerHour: 0,
    latenessP99Ms: undefined,
    speaker: {
      speakers: summary.speakers.length,
      unmeasured,
      targetTrials: summary.targetTrials,
      impostorTrials: summary.impostorTrials,
      acceptance: summary.acceptance,
      rejection: summary.rejection,
      meanEer: summary.meanEer,
    },
  };
}

/** A report `bench table` reads like a replay run's: pipeline `speaker`, one row per speaker rule row. */
export function speakerReport(summaries: readonly SpeakerSummary[], meta: SpeakerRunMeta): Record<string, unknown> {
  return { pipeline: "speaker", mode: "fast", ...meta, rows: summaries.map(speakerRow) };
}
