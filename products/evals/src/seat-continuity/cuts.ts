import { createHash } from "node:crypto";
import { constants, copyFileSync, createReadStream, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { readJsonLines } from "@titan-design/locator";
import { assertFreshOut, assertOutsideWorkTree } from "../private/out-dir.js";
import { openEvents, openPulls, type EventRow, type EventStore, type PullStore } from "./stores.js";
import { findCompactions, findTeleports, opensSession, parseRow, visibleText, type CutPoint } from "./transcript.js";
import { buildAnswerKey, questionCeiling, QUESTIONS_PER_CUT, type AnswerKey, type Segment } from "./truth.js";

export interface CutOptions {
  events: string;
  factory: string;
  profilesRoot: string;
  out: string;
  model: string;
  /** Defaults to `model`. */
  largeModel?: string;
  seatCuts: number;
  largeCuts: number;
  perSeat: number;
  minQuestions: number;
  seed: string;
}

type CutSet = "seat" | "large";

interface Candidate {
  id: string;
  set: CutSet;
  seat: string;
  startEvent: number;
  session: string;
  point: CutPoint;
  compaction?: number;
  handoff?: { event: number; successorSession: string | undefined };
}

interface ArchivedSource {
  session: string;
  file: string;
  sha256: string;
}

interface CutRecord extends Omit<Candidate, "point" | "startEvent"> {
  at: string;
  model: string;
  contextTokens: number;
  lines: number;
  /** Rows dropped because they were stamped after the cut, though written before it. */
  lateRows: number;
  transcript: { file: string; sha256: string };
  questions: { file: string; sha256: string; count: number; yes: number };
  unsupported: AnswerKey["unsupported"];
  short: AnswerKey["short"];
}

export interface CutManifest {
  schema: "titan.seat-continuity-cuts/v1";
  seed: string;
  model: string;
  cuts: CutRecord[];
  sources: ArchivedSource[];
  countsBySeat: Record<CutSet, Record<string, number>>;
  droppedQuestions: number;
  skipped: Record<string, number>;
  /** Teleports whose predecessor and successor transcripts both survive, and how many successors opened the old one. */
  successorReachBack: { joined: number; opened: number };
}

const SEAT_BAND = { min: 200_000, max: 340_000 };
const LARGE_MIN_TOKENS = 360_000;
/** A refused teleport is retried within minutes; the cut goes before the first try, so no draft handoff is left in the copy. */
const TELEPORT_RETRY_MS = 30 * 60_000;
/** The handoff row is logged by the broker just after the call is written. */
const HANDOFF_LAG_MS = 60_000;
const SESSION_FILE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/;
const MAX_DEPTH = 4;

/** Session id to transcript path. The depth stops short of a session's own `subagents/` files. */
export function findTranscripts(root: string, depth = 1): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && depth < MAX_DEPTH) for (const [id, file] of findTranscripts(path, depth + 1)) found.set(id, file);
    else if (entry.isFile() && SESSION_FILE.test(entry.name)) found.set(basename(entry.name, ".jsonl"), path);
  }
  return found;
}

class Tally {
  readonly counts: Record<string, number> = {};
  add(reason: string): void {
    this.counts[reason] = (this.counts[reason] ?? 0) + 1;
  }
}

interface Build {
  options: CutOptions;
  events: EventStore;
  pulls: PullStore;
  transcripts: Map<string, string>;
  skipped: Tally;
  sources: Map<string, ArchivedSource>;
}

const sessionRows = (events: EventStore, agentId: string): EventRow[] => [...events.read("spawnOf", agentId), ...events.read("lifecycleOf", agentId)].filter((row) => row.sessionId !== null);

/** The point before the last teleport call made for this handoff, or before the first of a run of retries. */
export function teleportPoint(teleports: readonly CutPoint[], handoffAt: number): CutPoint | undefined {
  const calls = teleports.filter((call) => call.at <= handoffAt + HANDOFF_LAG_MS);
  let index = calls.length - 1;
  while (index > 0 && (calls[index]?.at ?? 0) - (calls[index - 1]?.at ?? 0) <= TELEPORT_RETRY_MS) index -= 1;
  return calls[index];
}

interface JoinedHandoff {
  row: EventRow;
  session: string;
  startEvent: number;
  path: string;
  successorSession: string | undefined;
}

function joinHandoffs(build: Build): JoinedHandoff[] {
  return build.events.read("handoffs").flatMap((row) => {
    const rows = sessionRows(build.events, row.ref ?? "").filter((entry) => entry.ts <= row.ts);
    const session = rows.find((entry) => entry.sessionId === rows.at(-1)?.sessionId);
    const path = build.transcripts.get(session?.sessionId ?? "");
    if (!session?.sessionId || path === undefined) {
      build.skipped.add("handoff-without-transcript");
      return [];
    }
    const successorSession = row.successor === null ? undefined : (sessionRows(build.events, row.successor)[0]?.sessionId ?? undefined);
    return [{ row, session: session.sessionId, startEvent: session.id, path, successorSession }];
  });
}

function seatSkip(point: CutPoint | undefined, model: string): string | undefined {
  if (!point) return "teleport-call-not-found";
  if (point.contextTokens < SEAT_BAND.min || point.contextTokens > SEAT_BAND.max) return "teleport-outside-band";
  return point.model === model ? undefined : "teleport-other-model";
}

async function seatCandidates(build: Build, handoffs: readonly JoinedHandoff[]): Promise<Candidate[]> {
  const found: Candidate[] = [];
  for (const { row, session, startEvent, path, successorSession } of handoffs) {
    const point = teleportPoint(await findTeleports(path), row.ts);
    const reason = seatSkip(point, build.options.model);
    if (!point || reason) build.skipped.add(reason ?? "teleport-call-not-found");
    else found.push({ id: `seat-${row.id}`, set: "seat", seat: row.actor, session, startEvent, point, handoff: { event: row.id, successorSession } });
  }
  return found;
}

async function largeCandidates(build: Build): Promise<Candidate[]> {
  const found: Candidate[] = [];
  if (build.options.largeCuts === 0) return found;
  for (const [session, path] of build.transcripts) {
    const spawn = build.events.read("spawnOfSession", session)[0];
    if (!spawn?.target) continue;
    for (const point of await findCompactions(path)) {
      const reason = point.contextTokens < LARGE_MIN_TOKENS ? "compaction-below-360k" : point.model !== (build.options.largeModel ?? build.options.model) ? "compaction-other-model" : undefined;
      if (reason) build.skipped.add(reason);
      else found.push({ id: `large-${session.slice(0, 8)}-${point.ordinal}`, set: "large", seat: spawn.target, session, startEvent: spawn.id, point, compaction: point.ordinal });
    }
  }
  return found;
}

/** Newest first within a seat, and one from each seat in turn, so no seat fills a set while another waits. */
export function takeTurns<T extends { seat: string; point: { at: number } }>(candidates: readonly T[]): T[] {
  const turn = new Map<string, number>();
  return [...candidates]
    .sort((a, b) => b.point.at - a.point.at)
    .map((candidate) => {
      const round = turn.get(candidate.seat) ?? 0;
      turn.set(candidate.seat, round + 1);
      return { candidate, round };
    })
    .sort((a, b) => a.round - b.round)
    .map(({ candidate }) => candidate);
}

async function fileHash(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** Copies a source into the output before anything is read from it for a cut: hosts delete old transcripts. */
async function archive(build: Build, session: string): Promise<string | undefined> {
  const path = build.transcripts.get(session);
  if (path === undefined) return undefined;
  const file = join("sources", `${session}.jsonl`);
  const copy = join(build.options.out, file);
  if (!build.sources.has(session)) {
    copyFileSync(path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    build.sources.set(session, { session, file, sha256: await fileHash(copy) });
  }
  return copy;
}

interface WrittenCopy {
  segments: Segment[];
  lines: number;
  lateRows: number;
  sha256: string;
}

/** Writes the copy that ends at the cut, and returns the text the seat had seen by then. */
export async function writeCutCopy(source: string, point: CutPoint, target: string): Promise<WrittenCopy> {
  const out = await open(target, "wx", 0o600);
  const written: WrittenCopy = { segments: [], lines: 0, lateRows: 0, sha256: "" };
  const hash = createHash("sha256");
  let index = 0;
  let at = 0;
  try {
    for await (const line of readJsonLines(source)) {
      if (index++ >= point.lines) break;
      const row = parseRow(line.text);
      const stamp = row?.timestamp === undefined ? at : Date.parse(row.timestamp);
      if (stamp > point.at) {
        written.lateRows += 1;
        continue;
      }
      at = stamp;
      written.lines += 1;
      await out.write(`${line.text}\n`);
      hash.update(`${line.text}\n`);
      if (row) for (const text of visibleText(row)) written.segments.push({ line: written.lines, at, text });
    }
  } finally {
    await out.close();
  }
  return { ...written, sha256: hash.digest("hex") };
}

/** Builds one cut, or undefined when too few questions have support. */
async function buildCut(build: Build, candidate: Candidate): Promise<CutRecord | undefined> {
  const { out, seed, minQuestions } = build.options;
  const { point, startEvent, ...facts } = candidate;
  const source = await archive(build, candidate.session);
  if (source === undefined) return undefined;
  const dir = join("cuts", candidate.id);
  mkdirSync(join(out, dir), { mode: 0o700 });
  const transcript = join(dir, "transcript.jsonl");
  const copy = await writeCutCopy(source, point, join(out, transcript));
  const key = buildAnswerKey(build.events, build.pulls, { seat: candidate.seat, startEvent, at: point.at, segments: copy.segments }, `${seed}/${candidate.id}`);
  if (key.questions.length < minQuestions) {
    rmSync(join(out, dir), { recursive: true });
    build.skipped.add(`${candidate.set}-too-few-questions`);
    return undefined;
  }
  if (candidate.handoff?.successorSession) await archive(build, candidate.handoff.successorSession);
  return {
    ...facts,
    at: new Date(point.at).toISOString(),
    model: point.model,
    contextTokens: point.contextTokens,
    lines: copy.lines,
    lateRows: copy.lateRows,
    transcript: { file: transcript, sha256: copy.sha256 },
    questions: writeQuestions(out, join(dir, "questions.json"), key),
    unsupported: key.unsupported,
    short: key.short,
  };
}

function writeQuestions(out: string, file: string, { questions }: AnswerKey): CutRecord["questions"] {
  const text = `${JSON.stringify(questions, null, 2)}\n`;
  writeFileSync(join(out, file), text, { mode: 0o600 });
  const yes = questions.filter((question) => question.expected === "yes").length;
  return { file, sha256: createHash("sha256").update(text).digest("hex"), count: questions.length, yes };
}

/** Settled from the event log, so a seat that did nothing worth asking about is never copied. */
function hasEvents(build: Build, { set, seat, startEvent, point }: Candidate): boolean {
  const enough = questionCeiling(build.events, { seat, startEvent, at: point.at }) >= build.options.minQuestions;
  if (!enough) build.skipped.add(`${set}-too-few-events`);
  return enough;
}

async function fill(build: Build, candidates: readonly Candidate[], wanted: number, perSeat: Map<string, number>): Promise<CutRecord[]> {
  const cuts: CutRecord[] = [];
  for (const candidate of takeTurns(candidates)) {
    if (cuts.length >= wanted) break;
    const taken = perSeat.get(candidate.seat) ?? 0;
    const cut = taken < build.options.perSeat && hasEvents(build, candidate) ? await buildCut(build, candidate) : undefined;
    if (!cut) continue;
    perSeat.set(candidate.seat, taken + 1);
    cuts.push(cut);
  }
  return cuts;
}

/** Half the large set follows an earlier compaction, to show whether a summary of a summary loses more. */
async function fillLarge(build: Build, candidates: readonly Candidate[]): Promise<CutRecord[]> {
  const perSeat = new Map<string, number>();
  const half = Math.floor(build.options.largeCuts / 2);
  const later = await fill(build, candidates.filter((candidate) => (candidate.compaction ?? 1) > 1), half, perSeat);
  const first = await fill(build, candidates.filter((candidate) => candidate.compaction === 1), build.options.largeCuts - half, perSeat);
  return [...later, ...first];
}

async function successorReachBack(build: Build, handoffs: readonly JoinedHandoff[]): Promise<CutManifest["successorReachBack"]> {
  const counts = { joined: 0, opened: 0 };
  for (const { session, successorSession } of handoffs) {
    const path = build.transcripts.get(successorSession ?? "");
    if (path === undefined) continue;
    counts.joined += 1;
    if (await opensSession(path, session)) counts.opened += 1;
  }
  return counts;
}

function countBySeat(cuts: readonly CutRecord[], set: CutSet): Record<string, number> {
  const tally = new Tally();
  for (const cut of cuts) if (cut.set === set) tally.add(cut.seat);
  return tally.counts;
}

async function runBuild(build: Build): Promise<CutManifest> {
  const { options } = build;
  const handoffs = joinHandoffs(build);
  const seat = await fill(build, await seatCandidates(build, handoffs), options.seatCuts, new Map());
  const cuts = [...seat, ...(await fillLarge(build, await largeCandidates(build)))];
  return {
    schema: "titan.seat-continuity-cuts/v1",
    seed: options.seed,
    model: options.model,
    cuts,
    sources: [...build.sources.values()],
    countsBySeat: { seat: countBySeat(cuts, "seat"), large: countBySeat(cuts, "large") },
    droppedQuestions: cuts.reduce((sum, cut) => sum + QUESTIONS_PER_CUT - cut.questions.count, 0),
    skipped: build.skipped.counts,
    successorReachBack: await successorReachBack(build, handoffs),
  };
}

export async function buildCuts(options: CutOptions): Promise<CutManifest> {
  await assertOutsideWorkTree(options.out);
  assertFreshOut(options.out);
  const events = openEvents(options.events);
  const pulls = openPulls(options.factory);
  try {
    for (const dir of ["cuts", "sources"]) mkdirSync(join(options.out, dir), { recursive: true, mode: 0o700 });
    const build: Build = { options, events, pulls, transcripts: findTranscripts(options.profilesRoot), skipped: new Tally(), sources: new Map() };
    const manifest = await runBuild(build);
    writeFileSync(join(options.out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    return manifest;
  } finally {
    events.close();
    pulls.close();
  }
}
