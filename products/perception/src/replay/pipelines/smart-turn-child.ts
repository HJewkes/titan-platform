// Entry of the smart-turn pipeline's model process, forked by `startSmartTurnProcess` with its init as argv[2].
// Any failure exits non-zero, which the parent reads as a failed load or a dead model process.
import { serveDetector } from "./smart-turn-serve.js";

serveDetector(process.argv[2]).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
