// The model-process side of the smart-turn pipeline, run by `smart-turn-child.ts`.
import { performance } from "node:perf_hooks";
import { smartTurn } from "@titan-design/turn-detect";
import { isSmartTurnInit, type FromDetector, type ToDetector } from "./smart-turn-process.js";

/** Loads the model, says so, then answers each prediction under its sequence number; exits when the parent goes. */
export async function serveDetector(initJson: string | undefined): Promise<void> {
  if (!process.send) throw new Error("smart-turn model process started without an IPC channel");
  const send = (message: FromDetector) => void process.send?.(message);
  const init: unknown = JSON.parse(initJson ?? "null");
  if (!isSmartTurnInit(init)) throw new Error("smart-turn model process started without its init");
  const detector = await smartTurn({ modelPath: init.modelPath, threshold: init.threshold });
  process.on("disconnect", () => process.exit(0));
  process.on("message", ({ seq, samples }: ToDetector) => {
    const started = performance.now();
    detector.predict(samples).then(
      ({ probability, complete }) => send({ seq, probability, complete, inferenceMs: performance.now() - started }),
      (error: unknown) => send({ seq, error: error instanceof Error ? error.message : String(error) }),
    );
  });
  send({ loaded: true });
}
