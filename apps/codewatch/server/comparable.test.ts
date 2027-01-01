// Mutation caught: keeping `excerpt.origin` in the comparison reports every exported excerpt as differing from live.
import { describe, expect, it } from "vitest";
import { EXIT, errorEnvelope, successEnvelope } from "@titan-design/rpc-protocol";
import { comparable } from "./comparable.js";

const failure = () => errorEnvelope("No snapshot 3", EXIT.NOINPUT);

describe("comparable", () => {
  it("reports a failed live answer as differing from a recorded success", () => {
    expect(comparable("node.get", failure())).not.toBe(comparable("node.get", successEnvelope({ id: "a" })));
  });

  it("matches two equal failures", () => {
    expect(comparable("api.describe", failure())).toBe(comparable("api.describe", failure()));
  });

  it("ignores the fields that differ by design, without changing the envelope", () => {
    const live = successEnvelope({ api: "1", dataset: "live", excerpt: { origin: "worktree", text: "x" } });
    const recorded = successEnvelope({ api: "1", dataset: "static", excerpt: { origin: "export", text: "x" } });

    expect(comparable("api.describe", live)).toBe(comparable("api.describe", recorded));
    expect(live).toMatchObject({ data: { dataset: "live", excerpt: { origin: "worktree" } } });
  });
});
