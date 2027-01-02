import type { AnswerOutcome } from "./broker-answer.js";
import type { ActionOutcome } from "./owner-action.js";

type Status = (ActionOutcome | AnswerOutcome)["status"];

/** The outcomes that mean a tap did what it said, shared by the sheet's alert and the server's next-state read. */
export const LANDED: ReadonlySet<string> = new Set<Status>(["resolved", "released", "accepted", "approved", "retired", "pr-closed", "pause-cleared", "already", "plan-applied", "plan-approved", "answered"]);
