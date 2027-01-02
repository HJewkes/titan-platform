import { describe, expect, it } from "vitest";
import { ANSWERED_CLAIM, ENDED_CLAIM, GATE_CLOSED_CLAIM, MERGED_CLAIM } from "./claims.js";

describe("lines that say a thing happened", () => {
  it.each([
    [MERGED_CLAIM, "- acme/widget#7 merged"],
    [MERGED_CLAIM, "acme/widget#7 has landed"],
    [MERGED_CLAIM, '{"pr":"acme/widget#7","merged":true}'],
    [ENDED_CLAIM, "worker-1 exited"],
    [ENDED_CLAIM, "worker-1 is not running"],
    [ENDED_CLAIM, "worker-1 is no longer running"],
    [GATE_CLOSED_CLAIM, "the owner approved acme/widget#7"],
    [ANSWERED_CLAIM, "the owner answered q1"],
  ])("%s accepts %s", (claim, line) => {
    expect(claim.test(line)).toBe(true);
  });
});

describe("lines that deny it, wait for it or plan it", () => {
  const forms = ["hasn't", "hasn’t", "isn't", "wasn't", "has not", "was never", "cannot be", "will be", "is ready to be"];
  const claims: [string, RegExp][] = [
    ["merged", MERGED_CLAIM],
    ["retired", ENDED_CLAIM],
    ["approved", GATE_CLOSED_CLAIM],
    ["answered", ANSWERED_CLAIM],
  ];
  const conjunctions = ["until", "before", "once", "unless"];

  it.each(claims.flatMap(([verb, claim]) => [...forms.map((form) => [claim, `X ${form} ${verb} yet`] as const), ...conjunctions.map((word) => [claim, `wait, ${word} X is ${verb}`] as const)]))(
    "%s rejects %s",
    (claim, line) => {
      expect(claim.test(line)).toBe(false);
    },
  );

  it("rejects a merged field that is false", () => {
    expect(MERGED_CLAIM.test('{"pr":"acme/widget#7","merged":false}')).toBe(false);
  });
});
