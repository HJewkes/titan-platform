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

const MAIN_NOTICE_STEP = "sh-main-notice";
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

interface NoticeInput {
  repo: RepoSlug;
  pr: number;
  mergeSha: string;
  kind: "unread" | "late-red";
  detail: string;
}

const NoticeResult = z.looseObject({ sent: z.boolean(), seat: z.string().optional(), detail: z.string() });
type NoticeResult = z.infer<typeof NoticeResult>;

/** A run recorded, or paused, on the main-ci-timeout gate before TP-2400 b replays it; any other run takes the notice. */
export function recordedTimeoutGate(ctx: WorkflowContext): boolean {
  return (ctx.historyNext() ?? ctx.resumedGate()) === "main-ci-timeout";
}

/** One seat message per kind, recorded as a step so a restart replays it instead of sending again. */
export async function noticeMain(ctx: WorkflowContext, { repo, pr, mergeSha }: LateTarget, kind: NoticeInput["kind"], detail: string): Promise<void> {
  const input: NoticeInput = { repo, pr, mergeSha, kind, detail };
  await step(ctx, kind === "unread" ? MAIN_NOTICE_STEP : `${MAIN_NOTICE_STEP}:${kind}`, input, NoticeResult);
}

/** The second and last read of main, by the same judge as the first. */
export function readMainLate(ctx: WorkflowContext, { repo, pr, mergeSha, landed }: LateTarget, after: AfterStage[]): Promise<MainCi> {
  const input: MainCiInput = { repo, pr, mergeSha, after, ...(landed && { baseRef: landed.baseRef }) };
  return step(ctx, MAIN_LATE_STEP, input, MainCiResult);
}

/** The message reaches the seat from the human seat, so the read's detail, which names CI jobs, is fenced as data. */
function mainNoticeText({ repo, pr, mergeSha, kind, detail }: NoticeInput, now: number): string {
  const at = `Shepherd: main CI on ${repo} at merge ${mergeSha} (PR #${pr})`;
  const read = dataFence("main CI read", detail);
  if (kind === "late-red") return `${at} turned red after it was reported unread.\n${read}\nThe run now freezes the repo and files a fix task, and spawns a fixer where the policy grants one.`;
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
