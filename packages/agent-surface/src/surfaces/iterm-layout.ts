import { FIELD_ESCAPES, FIELD_SEPARATOR, FOCUSED, focusedSession, focusSession, GONE, LAYOUT_END, readLayout, UNFOCUSED } from "./iterm-scripts.js";
import { osascript, requireIterm } from "./iterm.js";
import type { AppleScriptRunner, SurfaceOptions } from "./options.js";

/** Screen points, with y measured down from the top of the main display. */
export interface ItermBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ItermSessionLayout {
  uuid: string;
  /** The device path, such as `/dev/ttys001`; empty when iTerm2 names none. */
  tty: string;
  columns: number;
  rows: number;
  profileName: string;
  name: string;
}

export interface ItermTabLayout {
  /** The tab its window is showing. */
  selected: boolean;
  sessions: ItermSessionLayout[];
}

export interface ItermWindowLayout {
  bounds: ItermBounds;
  tabs: ItermTabLayout[];
}

/** Windows, tabs and sessions, each in the order iTerm2 lists them. */
export interface ItermLayout {
  windows: ItermWindowLayout[];
}

export type ItermAccess = Pick<SurfaceOptions, "platform" | "runAppleScript">;

export const unescapeField = (field: string): string =>
  FIELD_ESCAPES.reduceRight((text, [char, code]) => text.replaceAll(code, char), field);

const integers = (fields: string[]): number[] | undefined =>
  fields.every(field => /^-?\d+$/.test(field)) ? fields.map(Number) : undefined;

const parseWindow = (fields: string[]): ItermWindowLayout | undefined => {
  const [left, top, right, bottom, ...extra] = integers(fields) ?? [];
  if (left === undefined || top === undefined || right === undefined || bottom === undefined || extra.length > 0) return undefined;
  return { bounds: { x: left, y: top, width: right - left, height: bottom - top }, tabs: [] };
};

const parseSession = (fields: string[]): ItermSessionLayout | undefined => {
  const [uuid, tty, columnCount, rowCount, profileName, name, ...extra] = fields;
  const [columns, rows] = integers([columnCount ?? "", rowCount ?? ""]) ?? [];
  if (!uuid || tty === undefined || columns === undefined || rows === undefined) return undefined;
  if (profileName === undefined || name === undefined || extra.length > 0) return undefined;
  return { uuid, tty: unescapeField(tty), columns, rows, profileName: unescapeField(profileName), name: unescapeField(name) };
};

const parseTab = ([selected, ...extra]: string[]): ItermTabLayout | undefined =>
  (selected === "1" || selected === "0") && extra.length === 0 ? { selected: selected === "1", sessions: [] } : undefined;

/** Adds one record to `windows`; false when it is malformed or has no parent. */
const addRecord = (windows: ItermWindowLayout[], line: string): boolean => {
  const [kind, ...fields] = line.split(FIELD_SEPARATOR);
  if (kind === "w") {
    const window = parseWindow(fields);
    return window !== undefined && windows.push(window) > 0;
  }
  const tabs = windows.at(-1)?.tabs;
  if (kind === "t") {
    const tab = parseTab(fields);
    return tab !== undefined && tabs !== undefined && tabs.push(tab) > 0;
  }
  const session = kind === "s" ? parseSession(fields) : undefined;
  const sessions = tabs?.at(-1)?.sessions;
  return session !== undefined && sessions !== undefined && sessions.push(session) > 0;
};

/** All or nothing: a layout missing one pane would read as that pane having closed. */
const parseLayout = (answer: string): ItermLayout | undefined => {
  const lines = answer.split("\n");
  if (lines.pop() !== LAYOUT_END) return undefined;
  const windows: ItermWindowLayout[] = [];
  return lines.every(line => addRecord(windows, line)) ? { windows } : undefined;
};

/** Runs one script against an iTerm2 that is already up; undefined when it cannot be asked. */
async function ask(script: string, options: ItermAccess): Promise<string | undefined> {
  const run: AppleScriptRunner = options.runAppleScript ?? osascript;
  try {
    await requireIterm(options, run);
    return await run(script);
  } catch {
    return undefined;
  }
}

/**
 * What iTerm2 has open. Undefined means it could not be asked (not running, not
 * a Mac, osascript failed or gave a partial answer), never "nothing is open".
 */
export async function readItermLayout(options: ItermAccess = {}): Promise<ItermLayout | undefined> {
  const answer = await ask(readLayout(), options);
  return answer === undefined ? undefined : parseLayout(answer);
}

/**
 * Select the session with this UUID and bring iTerm2 to the front. `gone` means
 * iTerm2 answered and lists no such session; undefined means it could not be asked.
 */
export async function focusItermSession(uuid: string, options: ItermAccess = {}): Promise<"focused" | "gone" | undefined> {
  const answer = await ask(focusSession(uuid), options);
  return answer === FOCUSED ? "focused" : answer === GONE ? "gone" : undefined;
}

/**
 * The UUID of the session the human is looking at. Null means none is: another
 * app is in front, or iTerm2 has no window. Undefined means it could not be asked.
 */
export async function readFocusedItermSession(options: ItermAccess = {}): Promise<string | null | undefined> {
  const answer = await ask(focusedSession(), options);
  if (answer === UNFOCUSED) return null;
  return answer !== undefined && /^[\w-]+$/.test(answer) ? answer : undefined;
}
