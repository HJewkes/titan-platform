import type { Logger } from "@titan-design/daemon";
import type { FactoryHost } from "./host.js";

/** Runs once the daemon listens: on a large database the build outlasts the deployer's wait for /health. Reads stay right without the index, so a failure is logged and startup goes on. */
export function indexFinishedRuns(host: FactoryHost, log: Logger): void {
  const startedAt = performance.now();
  try {
    if (host.runs.ensureFinishedIndex()) log.info({ ms: Math.round(performance.now() - startedAt) }, "indexed finished runs by completion time");
  } catch (err) {
    log.warn({ err }, "could not index finished runs; reads of recent history stay slow until the next start");
  }
}
