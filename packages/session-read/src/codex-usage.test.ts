// Mutation caught: `shouldUseProjection` returning true counts a raw-recorded total a second time.
import { describe, expect, it } from "vitest";
import { CodexUsageDecoder } from "./codex-usage.js";

const totals = (total: number) => ({ input_tokens: total - 1, output_tokens: 1, total_tokens: total });
const rawRecord = (total: number) => ({ thread_token_usage: totals(total) });
const projection = (total: number) => ({ info: { total_token_usage: totals(total) } });

const decoder = (): CodexUsageDecoder => new CodexUsageDecoder("source-1", "conversation-1");

describe("CodexUsageDecoder projection dedupe", () => {
  it("drops a projected total the raw record already reported", () => {
    const usage = decoder();
    usage.raw(rawRecord(10), "model", 1);

    expect(usage.projected(projection(10), null, 2)).toEqual([]);
  });

  it("keeps a projected total no raw record reported", () => {
    const usage = decoder();
    usage.raw(rawRecord(10), "model", 1);

    const [emission] = usage.projected(projection(15), "turn-1", 2);

    expect(emission).toMatchObject({
      path: ["payload", "info", "total_token_usage"],
      turnId: "turn-1",
      measurement: { kind: "snapshot", scope: "conversation", scopeId: "conversation-1", sequence: 2, tokens: { total: 15 } },
    });
  });

  it("keeps a projection that shares the total but differs in another count", () => {
    const usage = decoder();
    usage.raw(rawRecord(10), "model", 1);

    const differing = { info: { total_token_usage: { ...totals(10), cached_input_tokens: 3 } } };

    expect(usage.projected(differing, null, 2)).toHaveLength(1);
  });

  it("forgets reported totals after a compaction, in a new epoch", () => {
    const usage = decoder();
    usage.raw(rawRecord(10), "model", 1);
    usage.compact();

    const [emission] = usage.projected(projection(10), null, 2);

    expect(emission?.measurement).toMatchObject({ epoch: "source-1:usage:1" });
  });

  it("starts a new epoch when the running total drops, and dedupes within it", () => {
    const usage = decoder();
    usage.raw(rawRecord(20), "model", 1);

    const out = usage.raw(rawRecord(5), "model", 2);

    expect(out[0]?.measurement).toMatchObject({ epoch: "source-1:usage:1" });
    expect(usage.projected(projection(5), null, 3)).toEqual([]);
    expect(usage.projected(projection(20), null, 4)).toHaveLength(1);
  });

  it("emits nothing for a projection without usable totals", () => {
    expect(decoder().projected(null, null, 1)).toEqual([]);
    expect(decoder().projected({ info: {} }, null, 1)).toEqual([]);
  });
});
