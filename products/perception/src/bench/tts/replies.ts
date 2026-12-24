import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { spokenText } from "../../corpus/compose.js";
import type { Term } from "../../corpus/spec.js";
import { defaultBenchDir } from "../rules.js";

const ReadingSchema = z.object({ written: z.string().min(1), spoken: z.string().min(1) });

const ReplySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** The reply as a model would write it, code identifiers included; the feeder releases its words. */
  text: z.string().min(1),
});

export const RepliesRule = z.object({
  tokensPerSecond: z.number().positive(),
  /** Replies spoken first and dropped, so the measured ones meet a warm engine. */
  warmups: z.number().int().nonnegative(),
  /** Written form to spoken reading, as the corpus terms spec does; a `[word](/phonemes/)` reading is Kokoro markup. */
  readings: z.array(ReadingSchema),
  replies: z.array(ReplySchema).min(1),
});

export type RepliesRule = z.infer<typeof RepliesRule>;
export type Reply = z.infer<typeof ReplySchema>;

export const defaultRepliesFile = (): string => join(defaultBenchDir(), "replies.json");

export function readReplies(path: string): RepliesRule {
  return RepliesRule.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** The text a voice is given for one written sentence, through the corpus's own term substitution. */
export function spokenSentence(sentence: string, readings: RepliesRule["readings"]): string {
  const terms: Term[] = readings.map((r) => ({ term: r.written, aliases: [r.written], ...r }));
  return spokenText(sentence, terms);
}
