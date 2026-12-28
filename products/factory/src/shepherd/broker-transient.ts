import { BrokerUnavailableError, DispatchTimeoutError } from "@titan-design/agent-dispatch";
import { failureOf } from "./error-class.js";
import { ReviewerAskTimedOut, ReviewerBrokerBusy, ReviewerBrokerDown, ReviewerRosterUnread } from "./review-wait.js";

/** The broker's own failures that clear with time; a permission, missing-file or parse failure reads the same every time. */
const TRANSIENT = [ReviewerAskTimedOut, ReviewerRosterUnread, ReviewerBrokerDown, ReviewerBrokerBusy, DispatchTimeoutError, BrokerUnavailableError];

export const transient = (error: unknown): boolean =>
  TRANSIENT.some((kind) => error instanceof kind) || /^HTTP 5\d\d$/.test(failureOf(error));
