// Must stay the first import: contract.ts builds its zod objects while it is imported, and zod reads the jitless setting then.
import "./zod-jitless.js";
import { startPanel } from "./panel-page.js";

startPanel();
