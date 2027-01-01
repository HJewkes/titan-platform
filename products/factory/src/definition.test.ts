import type { AuthorizeRequest, WorkflowContext } from "@titan-design/workflow";
import { describe, expect, it, vi } from "vitest";
import { assertRegistered, defineWorkflow, guardedContext } from "./definition.js";

const REQUEST: AuthorizeRequest = { action: "merge", subject: { repo: "example/widgets", pr: "7", headSha: "a1b2c3" } };

function fakeContext(): WorkflowContext {
  const unused = (): never => {
    throw new Error("not used here");
  };
  return {
    runId: "run-1",
    workflowName: "governed",
    signal: new AbortController().signal,
    param: () => undefined,
    iteration: () => 0,
    historyNext: () => undefined,
    resumedGate: () => undefined,
    recoveredInFlight: () => [],
    capability: () => { throw new Error("no capabilities in this fake"); },
    expireGates: () => [],
    dispatch: unused,
    seed: unused,
    assisted: unused,
    authorize: vi.fn(async () => ({ verdict: "allow" as const, ruleId: "MRG-OT" })),
  };
}

const definition = defineWorkflow({
  name: "governed",
  steps: [
    { id: "merge-authorize", kind: "authorize" },
    { id: "approve", kind: "assisted" },
  ],
  run: async () => undefined,
});

describe("guardedContext authorize", () => {
  it("passes a declared authorize step through to the runtime context", async () => {
    const ctx = fakeContext();

    await expect(guardedContext(ctx, definition).authorize("merge-authorize", REQUEST)).resolves.toEqual({ verdict: "allow", ruleId: "MRG-OT" });

    expect(ctx.authorize).toHaveBeenCalledWith("merge-authorize", REQUEST, undefined);
  });

  it("refuses authorize on a step declared assisted without reaching the runtime", async () => {
    const ctx = fakeContext();

    await expect(guardedContext(ctx, definition).authorize("approve", REQUEST)).rejects.toThrow('authorize("approve") does not match a declared authorize step');

    expect(ctx.authorize).not.toHaveBeenCalled();
  });
});

describe("guardedContext registry", () => {
  const registry = { entries: [{ name: "approve", op: "assisted" as const }] };
  const both = defineWorkflow({ name: "governed", steps: [{ id: "approve", kind: "assisted" }, { id: "merge-authorize", kind: "authorize" }], run: async () => undefined });

  it("A17: a call to an unregistered step id fails the run", async () => {
    const ctx = fakeContext();

    const refusal = await guardedContext(ctx, both, registry)
      .authorize("merge-authorize", REQUEST)
      .then(() => "allowed", (error: Error) => error.message);

    expect(refusal).toContain('authorize("merge-authorize") is not a registered step');

    expect(ctx.authorize).not.toHaveBeenCalled();
  });

  it("A17: a workflow declaring a step the registry lacks is refused by name", () => {
    expect(() => assertRegistered(both, registry)).toThrow("workflow governed: declared steps with no registry entry: merge-authorize");
  });
});
