import { dataFence } from "@titan-design/agent-dispatch";
import type { GitHubPort, RepoSlug } from "@titan-design/github";
import type { StepRoute, WorkflowContext } from "@titan-design/workflow";
import { z } from "zod";
import type { StepDeclaration } from "../definition.js";
import { isoAt } from "../time-iso.js";
import { codeRoute, step } from "../workflows/land.js";
import { failureOf } from "./error-class.js";
import { liveRoute, runSeat, toldDetail } from "./exit-notice.js";
import { MainCiResult, SH_MAIN_CI_TIMEOUT_MS, readMainCi, type AfterStage, type MainCi, type MainCiInput, type MainCiTiming } from "./main-ci-judge.js";
import type { ExitNoticePorts } from "./ports.js";
import { recordedGate } from "./recorded-main-gates.js";

export const MAIN_NOTICE_STEP = "sh-main-notice";
const MAIN_LATE_STEP = "sh-main-ci-late";
export const MAIN_LATE_STEPS: readonly StepDeclaration[] = [MAIN_NOTICE_STEP, MAIN_LATE_STEP].map((id) => ({ id, kind: "dispatch" as const }));

const HOUR_MS = 60 * 60_000;
const LATE_WATCH_MS = 24 * HOUR_MS;
/** One day in all, with no re-checks; a red is held as long as the first read holds one. */
const LATE_TIMING = { pollMs: 5 * 60_000, maxPollMs: HOUR_MS, timeoutMs: LATE_WATCH_MS, redHoldMs: SH_MAIN_CI_TIMEOUT_MS, maxRechecks: 0, scanMain: true };

interface LateTarget {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  landed?: { baseRef: string };
}

/** The last four each took the place of an owner gate (TP-6969): nothing frozen, or a freeze nothing in the run will end. */
type NoticeKind = "unread" | "late-red" | "unfrozen" | "red-again" | "no-fixer" | "still-frozen";

/** What a seat needs to end a freeze: the episode, this red's task, and the fix PR still marked, if any. */
interface FreezeFacts {
  episode: number | null;
  task?: string | null;
  fixPr?: number | null;
}

interface NoticeInput {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  kind: NoticeKind;
  /** May quote CI, GitHub or active-work, so the message fences it. */
  detail: string;
  freeze?: FreezeFacts;
}

const NoticeResult = z.looseObject({ sent: z.boolean(), seat: z.string().optional(), detail: z.string() });
type NoticeResult = z.infer<typeof NoticeResult>;

/** A run recorded, or paused, on the main-ci-timeout gate before TP-2400 b replays it; any other run takes the notice. */
export function recordedTimeoutGate(ctx: WorkflowContext): boolean {
  return recordedGate(ctx, "main-ci-timeout");
}

/** One seat message per kind, recorded as a step so a restart replays it instead of sending again. */
export async function noticeMain(ctx: WorkflowContext, { repo, pr, mergeSha }: LateTarget, kind: NoticeKind, detail: string, freeze?: FreezeFacts): Promise<void> {
  const input: NoticeInput = { repo, pr, mergeSha, kind, detail, ...(freeze && { freeze }) };
  await step(ctx, kind === "unread" ? MAIN_NOTICE_STEP : `${MAIN_NOTICE_STEP}:${kind}`, input, NoticeResult);
}

/** The second and last read of main, by the same judge as the first. */
export function readMainLate(ctx: WorkflowContext, { repo, pr, mergeSha, landed }: LateTarget, after: AfterStage[]): Promise<MainCi> {
  const input: MainCiInput = { repo, pr, mergeSha, after, ...(landed && { baseRef: landed.baseRef }) };
  return step(ctx, MAIN_LATE_STEP, input, MainCiResult);
}

const FROZEN_KINDS = {
  "red-again": "is red, and the repo was already frozen with a fix under way or merged. No second fixer is spawned.",
  "no-fixer": "is red. The repo is frozen, and Shepherd has no fixer on it.",
  "still-frozen": "is green, but the repo stays frozen.",
} as const;

/** The two ways out Shepherd offers without the owner: a marked fix PR, and the thaw on a green main. */
function wayOut({ repo, freeze }: NoticeInput): string {
  const { episode = null, task, fixPr } = freeze ?? {};
  const mark = `titan-factory shepherd fix-pr ${repo} <pr>${episode === null ? "" : ` --episode ${episode}`}`;
  return [
    ...(task ? [`Fix task: ${task}.`] : []),
    fixPr ? `PR #${fixPr} is marked as this episode's fix and still passes the freeze.` : `Next: register the PR that fixes main, then mark it with \`${mark}\`, so it merges through the freeze.`,
    "No owner gate is open. Shepherd reads main every 5 minutes and thaws the repo on a green commit after the red.",
  ].join("\n");
}

/** The message reaches the seat from the human seat, so the read's detail, which names CI jobs, is fenced as data. */
function mainNoticeText(input: NoticeInput, now: number): string {
  const { repo, pr, mergeSha, kind, detail } = input;
  const at = `Shepherd: main CI on ${repo} at merge ${mergeSha} (PR #${pr})`;
  const read = dataFence("main CI read", detail);
  if (kind === "late-red") return `${at} turned red after it was reported unread.\n${read}\nThe run now freezes the repo and files a fix task, and spawns a fixer where the policy grants one.`;
  if (kind === "unfrozen") return `Shepherd: main CI on ${repo} after PR #${pr} merged${mergeSha === "" ? "" : ` as ${mergeSha}`} is red or could not be read.\n${read}\nNo owner gate is open. Shepherd froze nothing, filed no task and spawned no fixer; if main is red, fix it from your seat.`;
  if (kind !== "unread") return `${at} ${FROZEN_KINDS[kind]}\n${read}\n${wayOut(input)}`;
  const until = isoAt(now + LATE_WATCH_MS);
  return `${at} is not red, but unread.\n${read}\nNo owner gate is open. Shepherd cleans up now and keeps reading main for ${LATE_WATCH_MS / HOUR_MS} h, until about ${until}: a green finishes the run, and a red freezes the repo and is reported here. If main is still unread then, the run ends with no further message.`;
}

/** Never throws: a notice nobody can take is recorded as unsent, and the run goes on. */
async function sendMainNotice(ports: ExitNoticePorts | undefined, input: NoticeInput, now: number): Promise<NoticeResult> {
  if (ports === undefined) return { sent: false, detail: "no seat notice is wired" };
  let seat: string | undefined;
  try {
    seat = (await runSeat(ports, input)) ?? ports.hubSeat?.();
    if (seat === undefined) return { sent: false, detail: `no single seat owns ${input.repo} and no hub seat is set` };
    const route = await liveRoute(ports, input.repo, seat);
    if ("none" in route) return { sent: false, seat, detail: route.none };
    seat = route.seat;
    await ports.send(seat, mainNoticeText(input, now));
    return { sent: true, seat, detail: toldDetail(route, `told ${seat}`) };
  } catch (error) {
    return { sent: false, ...(seat !== undefined && { seat }), detail: `the seat notice failed: ${failureOf(error)}` };
  }
}

export function mainLateRoutes(port: GitHubPort, { now, sleep }: Pick<MainCiTiming, "now" | "sleep">, notice: ExitNoticePorts | undefined): StepRoute[] {
  return [
    codeRoute(MAIN_NOTICE_STEP, now, (input: NoticeInput) => sendMainNotice(notice, input, now())),
    codeRoute(MAIN_LATE_STEP, now, (input: MainCiInput, signal, clock) => readMainCi(port, input, { ...LATE_TIMING, now, sleep, startedAt: clock.firstStartedAtMs }, signal)),
  ];
}
