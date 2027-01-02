import { TASK_ID } from "@titan-design/session-read";

const MAX_ENTITY_CHARS = 256;
/** Long enough for any `<owner>/<repo>` in front of a pull request number. */
const REPO_LOOK_BACK = 140;

const PR_NUMBER = /(#|\/pulls?\/)(\d+)(?!\w)/g;
const PR_IN_WORDS = /\b(?:PRs?|pull requests?)(?: (?:view|checks|diff|comment|edit|review|ready|merge|close|reopen|checkout))?[:\s]+(\d+)(?!\w|\.\d)/gi;
const REPO_BEFORE = /([\w.-]+\/[\w.-]+)$/;
const WHOLE_PR = /^(?:\S*?([\w.-]+\/[\w.-]+)(?:#|\/pull\/)|(?:PR\s*)?#?)(\d+)$/i;
const TOKEN = /[\p{L}\p{N}_@~./+-]+/gu;
const TOKEN_EDGES = /^(?:[-+]+|\.\/|@(?!.*\/))|[./+-]+$/g;
const SHA = /^[0-9a-f]{7,40}$/i;
const TASK_IDS = new RegExp(TASK_ID, "g");

/**
 * The things a text names, in the form `aboutKeys` looks them up by: pull requests as `#<n>` and `<owner>/<repo>#<n>`,
 * task ids, and every whole token that is shaped like an agent name, message id, commit sha or path.
 */
export function entitiesIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PR_NUMBER)) {
    const before = text.slice(Math.max(0, match.index - REPO_LOOK_BACK), match.index);
    // `&#39;` is an HTML entity.
    if (match[1] === "#" && before.endsWith("&")) continue;
    found.add(`#${match[2]}`);
    const repo = REPO_BEFORE.exec(before)?.[1];
    if (repo) found.add(`${repo.toLowerCase()}#${match[2]}`);
  }
  for (const [, number] of text.matchAll(PR_IN_WORDS)) found.add(`#${number}`);
  for (const [id] of text.matchAll(TASK_IDS)) found.add(id);
  for (const [raw] of text.matchAll(TOKEN)) {
    const token = tidy(raw);
    if (isIdentifier(token)) found.add(token);
  }
  return [...found];
}

/** The entity values that mean what the caller typed. A number with no repository means that pull request in any. */
export function aboutKeys(about: string): string[] {
  const text = about.trim();
  const [, repo, number] = WHOLE_PR.exec(text) ?? [];
  const keys = [tidy(text)];
  if (number) keys.push(repo ? `${repo.toLowerCase()}#${number}` : `#${number}`);
  if (new RegExp(`^(?:${TASK_ID.source})$`).test(text.toUpperCase())) keys.push(text.toUpperCase());
  return keys;
}

function tidy(token: string): string {
  const bare = token.replace(TOKEN_EDGES, "");
  return SHA.test(bare) ? bare.toLowerCase() : bare;
}

/** A plain word or a short number names nothing; an all-digit sha has seven or more. */
function isIdentifier(token: string): boolean {
  if (token.length > MAX_ENTITY_CHARS) return false;
  return /\p{L}/u.test(token) ? /[\d_./-]/.test(token) : SHA.test(token);
}
