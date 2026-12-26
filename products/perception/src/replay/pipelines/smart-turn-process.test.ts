import { afterEach, describe, expect, it, vi } from "vitest";
import { processDetector, startSmartTurnProcess, type DetectorPort, type DetectorStartDeps, type FromDetector, type ToDetector } from "./smart-turn-process.js";

/** A model process with no process behind it: the test reads what was sent and plays the child's side. */
function fakeChild() {
  const listeners = { message: [] as ((m: FromDetector) => void)[], error: [] as ((e: Error) => void)[], exit: [] as ((code: number | null) => void)[] };
  const posted: ToDetector[] = [];
  const state = { terminated: 0 };
  const port: DetectorPort = {
    postMessage: (message) => void posted.push(message),
    onMessage: (listener) => void listeners.message.push(listener),
    onError: (listener) => void listeners.error.push(listener),
    onExit: (listener) => void listeners.exit.push(listener),
  };
  return {
    port,
    posted,
    state,
    answer: (message: FromDetector) => listeners.message.forEach((l) => l(message)),
    error: (error: Error) => listeners.error.forEach((l) => l(error)),
    exit: (code: number | null) => listeners.exit.forEach((l) => l(code)),
    terminate: () => Promise.resolve(void (state.terminated += 1)),
  };
}

const samples = new Float32Array(4);
const INIT = { modelPath: "m.onnx", threshold: 0.5 };

function started(loadTimeoutMs = 60_000) {
  const child = fakeChild();
  const deps: DetectorStartDeps = { spawn: () => ({ port: child.port, terminate: child.terminate, pid: 4242 }), loadTimeoutMs };
  return { child, model: startSmartTurnProcess(INIT, deps) };
}

describe("processDetector", () => {
  afterEach(() => void vi.useRealTimers());

  it("leaves no timer behind once a prediction is answered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const child = fakeChild();
    const answer = processDetector(child.port).predict(samples);

    child.answer({ seq: child.posted[0]!.seq, probability: 0.7, complete: true, inferenceMs: 30 });

    await expect(answer).resolves.toMatchObject({ probability: 0.7 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("matches each answer to its request by sequence number, whatever order they come back in", async () => {
    const child = fakeChild();
    const detector = processDetector(child.port);

    const first = detector.predict(samples);
    const second = detector.predict(samples);
    const [a, b] = child.posted.map((m) => m.seq);
    child.answer({ seq: b!, probability: 0.2, complete: false, inferenceMs: 30 });
    child.answer({ seq: a!, probability: 0.9, complete: true, inferenceMs: 31 });

    expect(await Promise.all([first, second])).toEqual([{ probability: 0.9, complete: true, inferenceMs: 31 }, { probability: 0.2, complete: false, inferenceMs: 30 }]);
  });

  it("rejects only the prediction the model process failed", async () => {
    const child = fakeChild();
    const detector = processDetector(child.port);

    const failed = detector.predict(samples);
    child.answer({ seq: child.posted[0]!.seq, error: "non-finite probability" });
    const next = detector.predict(samples);
    child.answer({ seq: child.posted[1]!.seq, probability: 0.7, complete: true, inferenceMs: 30 });

    await expect(failed).rejects.toThrow(/non-finite probability/);
    await expect(next).resolves.toMatchObject({ probability: 0.7 });
  });

  it("fails a pending prediction, and every later one, once the model process exits", async () => {
    const child = fakeChild();
    const detector = processDetector(child.port);

    const pending = detector.predict(samples);
    child.exit(null);

    await expect(pending).rejects.toThrow(/exited with code null/);
    await expect(detector.predict(samples)).rejects.toThrow(/exited/);
    expect(child.posted).toHaveLength(1);
  });
});

describe("startSmartTurnProcess", () => {
  it("hands out the detector once the child says it loaded", async () => {
    const { child, model } = started();

    child.answer({ loaded: true });
    const detector = await model.detector;
    const answer = detector.predict(samples);
    child.answer({ seq: child.posted[0]!.seq, probability: 0.9, complete: true, inferenceMs: 28 });

    await expect(answer).resolves.toMatchObject({ complete: true });
    expect([model.pid, child.state.terminated]).toEqual([4242, 0]);
  });

  it("kills the child when it exits before loading, and rejects the detector", async () => {
    const { child, model } = started();

    child.exit(1);

    await expect(model.detector).rejects.toThrow(/exited with code 1 before it loaded/);
    expect(child.state.terminated).toBe(1);
  });

  it("kills the child when its spawn errors before loading", async () => {
    const { child, model } = started();

    child.error(new Error("spawn EACCES"));

    await expect(model.detector).rejects.toThrow("spawn EACCES");
    expect(child.state.terminated).toBe(1);
  });

  it("kills a child that never says it loaded once the load timeout passes", async () => {
    const { child, model } = started(5);

    await expect(model.detector).rejects.toThrow(/did not load within 5 ms/);
    expect(child.state.terminated).toBe(1);
  });

  it("kills the child at dispose once loaded", async () => {
    const { child, model } = started();
    child.answer({ loaded: true });
    await model.detector;

    await model.terminate();

    expect(child.state.terminated).toBe(1);
  });
});
