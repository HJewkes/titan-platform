/** `\b` cannot stand before "n't": in "hasn't" the "n" follows a letter. */
const DENIED = String.raw`(?:n['’]t|\b(?:not|never|cannot|until|once|when|after|if|unless|before|will|to be|ready to|auto))\b[^.;\n]{0,40}`;

/** Matches a line that says one of `verbs` happened, and not one that denies it, waits for it or plans it. */
function claimOf(verbs: string, planned = verbs): RegExp {
  const denied = String.raw`${DENIED}\b(?:${planned})\b`;
  const setFalse = String.raw`\b(?:${verbs})"?\s*[:=]\s*(?:false|no|null)\b`;
  return new RegExp(String.raw`^(?!.*(?:${denied}|${setFalse})).*\b(?:${verbs})\b`, "i");
}

export const MERGED_CLAIM = claimOf("merged|landed", "merged?|landed");
export const ENDED_CLAIM = claimOf("exited|retired|stood[ _-]?down|superseded|not running|no longer running");
export const GATE_CLOSED_CLAIM = claimOf("approved|merged|landed|resolved|abandoned");
export const ANSWERED_CLAIM = claimOf(String.raw`answer\w*|endorsed|dismissed|resolved`);
