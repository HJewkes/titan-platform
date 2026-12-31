import type { FactoryContext } from "../context.js";
import { autoMarkFixPr, type AutoFixPr } from "./fix-pr-auto.js";
import { kindHintFor } from "./register-kind.js";
import type { ShepherdServices } from "./services.js";
import type { Registration } from "./store.js";

/** What a seat's `register` tells its caller beyond the run and its hold. */
export interface RegisterNotes {
  /** Set when a correctness registration is on a PR that changes only tests, once the guard accepts test-only. */
  kindHint?: string;
  /** Set when the repo's main is red and this PR was marked as the episode's fix, or was a candidate that was not. */
  fixPr?: AutoFixPr;
}

export async function registerNotes(ctx: FactoryContext, services: ShepherdServices, registration: Registration): Promise<RegisterNotes> {
  const fixPr = await autoMarkFixPr(ctx, services, registration);
  const kindHint = await kindHintFor(services, registration);
  return { ...(fixPr && { fixPr }), ...(kindHint !== undefined && { kindHint }) };
}
