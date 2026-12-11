import type { BenchTtsEngine, Clock } from "./engine.js";
import { planSentences, type PlannedSentence } from "./feed.js";
import { replyMetrics, timeReply, type ReplyMetrics } from "./measure.js";
import { spokenSentence, type RepliesRule, type Reply } from "./replies.js";

/** Spoken once after load, so the cold load covers whatever an engine defers to its first call. */
const FIRST_CALL_TEXT = "Hello.";

export type ReplyResult =
  | { id: string; status: "ok"; sentences: number; metrics: ReplyMetrics }
  | { id: string; status: "failed"; reason: string };

export interface TtsRun {
  engine: { name: string; device: string; threads: string; versions: Record<string, string> };
  /** Engine load through its first one-word sentence. */
  coldLoadMs: number;
  replies: ReplyResult[];
}

async function coldLoad(load: () => Promise<BenchTtsEngine>, clock: Clock): Promise<{ engine: BenchTtsEngine; coldLoadMs: number }> {
  const start = clock.now();
  const engine = await load();
  await engine.speak(FIRST_CALL_TEXT, () => undefined);
  return { engine, coldLoadMs: clock.now() - start };
}

function spokenPlan(reply: Reply, rule: RepliesRule): PlannedSentence[] {
  return planSentences(reply.text, rule.tokensPerSecond).map((s) => ({ ...s, text: spokenSentence(s.text, rule.readings) }));
}

/** A reply with a word the engine cannot read fails before it is spoken, and so does one the engine rejects. */
async function measureReply(engine: BenchTtsEngine, reply: Reply, rule: RepliesRule, clock: Clock): Promise<ReplyResult> {
  const plan = spokenPlan(reply, rule);
  const unreadable = [...new Set(plan.flatMap((s) => engine.unreadable(s.text)))];
  if (unreadable.length > 0) return { id: reply.id, status: "failed", reason: `${engine.name} cannot read: ${unreadable.join(", ")}` };
  try {
    const timings = await timeReply(engine, plan, clock);
    return { id: reply.id, status: "ok", sentences: plan.length, metrics: replyMetrics(timings) };
  } catch (err) {
    return { id: reply.id, status: "failed", reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Loads the engine, speaks the warm-up replies and drops them, then measures every reply in order. */
export async function runTtsBench(load: () => Promise<BenchTtsEngine>, rule: RepliesRule, clock: Clock): Promise<TtsRun> {
  const { engine, coldLoadMs } = await coldLoad(load, clock);
  for (const reply of rule.replies.slice(0, rule.warmups)) await measureReply(engine, reply, rule, clock);
  const replies: ReplyResult[] = [];
  for (const reply of rule.replies) replies.push(await measureReply(engine, reply, rule, clock));
  return { engine: { name: engine.name, device: engine.device, threads: engine.threads, versions: engine.describe() }, coldLoadMs, replies };
}
