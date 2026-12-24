import type { Moment, ProbedMoment } from "@titan-design/render-qa";
import type { Stage } from "../anchor-grid.js";
import { clippedText, type MeasuredText } from "../clip-checks.js";
import { contentFillFindings } from "../content-fill.js";
import { anchorFindings, type QaFinding } from "../occupancy-checks.js";
import { buildOccupancy, CUSTOM_LAYER_ELEMENT, type BeatLayout, type OccupancyTable } from "../occupancy-table.js";
import { emptyStageRuns, type StageMoment } from "../stage-empty-checks.js";
import type { MeasuredFinding } from "./qa-report.js";
import type { QaTimeline } from "./qa-timeline.js";

/** What the page-measured checks read: the moments QA sampled, the probe at each one in the same order, and the MP4's frame change. */
interface MeasuredInput {
  timeline: QaTimeline;
  moments: readonly Moment[];
  probed: readonly ProbedMoment[];
  diffs: readonly number[];
  fps: number;
  stage: Stage;
  /** Beats shown over a supplied plate: it fills the frame where the DOM shows nothing, so content-fill and stage-empty skip them. */
  plated?: ReadonlySet<string>;
}

const stageMoment = (moment: ProbedMoment): StageMoment => ({ beat: moment.beat, t: moment.t, boxes: moment.boxes });

const measuredTexts = (moment: ProbedMoment): MeasuredText[] =>
  moment.texts.map(({ element, text, lines, clips }) => ({ beat: moment.beat, t: moment.t, element, text, lines, clips }));

const contentBoxes = (moment: ProbedMoment) => moment.boxes.filter((box) => !box.decor);

/** A beat whose frames never change from its first frame to its settled one: an identical frame at t and t + 0.5 fails. */
function motionFindings(timeline: QaTimeline, settled: readonly Moment[], diffs: readonly number[], fps: number): QaFinding[] {
  const settledAt = new Map(settled.map((moment) => [moment.beat, moment.t]));
  return timeline.beats.flatMap((beat): QaFinding[] => {
    const endT = settledAt.get(beat.id);
    const from = Math.round(beat.startS * fps);
    const to = endT === undefined ? from : Math.round(endT * fps);
    // The first frame's change is the cut from the beat before, not motion of this beat's own.
    if (to <= from || diffs.slice(from + 1, to + 1).some((share) => share > 0)) return [];
    const message = `${beat.id}: no frame changed from ${beat.startS.toFixed(2)} s to its settled sample at ${endT!.toFixed(2)} s`;
    return [{ code: "motion-happened", severity: "error", message, beat: beat.id, t: endT! }];
  });
}

/** Content-fill names every content element of its moment, so its anchors say where the narrow content sits. */
function fillFindings(settled: readonly ProbedMoment[], stage: Stage): QaFinding[] {
  return contentFillFindings(settled.map(stageMoment), stage).map((finding) => {
    const moment = settled.find((m) => m.beat === finding.beat && m.t === finding.t);
    return { ...finding, elements: moment ? contentBoxes(moment).map((box) => box.element) : [] };
  });
}

/** Each custom-layer beat's declared anchors, which place its layer in the occupancy table where its DOM may not. */
export const layerLayouts = (timeline: QaTimeline): BeatLayout[] =>
  timeline.beats.flatMap((beat) => (beat.layer === "custom" && beat.anchors ? [{ beat: beat.id, layer: beat.layer, anchors: beat.anchors }] : []));

const settledProbes = (input: Pick<MeasuredInput, "moments" | "probed">): ProbedMoment[] => input.probed.filter((_, i) => input.moments[i]?.kind === "end");

/** One occupancy table per settled moment, keyed by the probe's element names, which the findings name too. */
function occupancy(timeline: QaTimeline, settled: readonly ProbedMoment[], stage: Stage): OccupancyTable[] {
  const marks = settled.map((m) => ({ beat: m.beat, t: m.t, elements: contentBoxes(m).map((box) => ({ id: box.element, box: box.box })) }));
  return buildOccupancy({ stage, layouts: layerLayouts(timeline), marks });
}

/** The tables `measuredFindings` anchors on, one per settled probed moment, for the stage to store as `occupancy.json`. */
export const settledOccupancy = (input: Pick<MeasuredInput, "timeline" | "moments" | "probed" | "stage">): OccupancyTable[] =>
  occupancy(input.timeline, settledProbes(input), input.stage);

/** A finding on a custom-layer beat that names no element of its own is the layer's, so it reports the layer's anchors. */
function layerOwned(timeline: QaTimeline, findings: readonly QaFinding[]): QaFinding[] {
  const custom = new Set(layerLayouts(timeline).map((layout) => layout.beat));
  return findings.map((finding) => (custom.has(finding.beat) && !finding.elements?.length && !finding.box ? { ...finding, elements: [CUSTOM_LAYER_ELEMENT] } : finding));
}

/**
 * The page-measured checks (TP-2610, TP-4105): motion between each beat's start and its settled sample, and at the
 * settled moments clipped text and content fill; an empty stage over every probed moment. Each finding carries the
 * anchor cells its elements sit on when the beat's occupancy table holds them, else the beat alone.
 */
export function measuredFindings(input: MeasuredInput): MeasuredFinding[] {
  const settledMoments = input.moments.filter((moment) => moment.kind === "end");
  const settled = settledProbes(input);
  const unplated = (moment: ProbedMoment): boolean => !input.plated?.has(moment.beat);
  const findings = [
    ...motionFindings(input.timeline, settledMoments, input.diffs, input.fps),
    ...clippedText(settled.flatMap(measuredTexts)),
    ...fillFindings(settled.filter(unplated), input.stage),
    ...emptyStageRuns(input.probed.filter(unplated).map(stageMoment), { x: 0, y: 0, ...input.stage }),
  ];
  return anchorFindings(layerOwned(input.timeline, findings), settledOccupancy(input), input.stage).map((anchored, i) => {
    const { t } = findings[i]!;
    return { code: anchored.code, severity: anchored.severity, beat: anchored.beat, ...(t === undefined ? {} : { t }), anchors: anchored.anchors, message: anchored.message };
  });
}
