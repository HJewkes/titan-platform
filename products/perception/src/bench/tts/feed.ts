/** A sentence the splitter hands to the engine, and when its last token arrived, in ms after the first token. */
export interface PlannedSentence {
  text: string;
  closeAtMs: number;
}

const SENTENCE_END = /[.!?]["')\]`]*$/;

/**
 * The token feeder and sentence splitter as a schedule: token i (a whitespace-separated word) arrives at
 * i / tokensPerSecond, and a sentence closes on the token that ends it, so the first token is time zero. Words
 * after the last full stop close with the final token.
 */
export function planSentences(text: string, tokensPerSecond: number): PlannedSentence[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const msPerToken = 1000 / tokensPerSecond;
  const sentences: PlannedSentence[] = [];
  let open: string[] = [];
  tokens.forEach((token, i) => {
    open.push(token);
    if (!SENTENCE_END.test(token) && i < tokens.length - 1) return;
    sentences.push({ text: open.join(" "), closeAtMs: i * msPerToken });
    open = [];
  });
  return sentences;
}
