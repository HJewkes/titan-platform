import { asString, escapeHandlers, rememberFocus, restoreFocus } from "./iterm-scripts.js";

/**
 * The scripts that open a saved layout, one pane each. All are constants: what
 * varies arrives through `on run argv`, so no value is ever AppleScript source.
 *
 * Every opening script takes the pane's command and profile name first (an empty
 * profile name means the default profile) and then what its placement needs. The
 * command leads because osascript would read a first argument starting with `-`,
 * such as a negative bound, as one of its own options.
 */

/** `@@opened@@|uuid|window id`; the window id is empty unless the pane opened a window. */
export const OPENED = "@@opened@@";

/** `@@failed@@|reason`: iTerm2 refused before anything opened. */
export const FAILED = "@@failed@@";

/** The pane may exist: the error came after the create call, or iTerm2 never answered it. */
const MAYBE_OPENED = "@@maybe-opened@@";

/** What AppleScript raises when an application does not answer an event in time. */
const EVENT_TIMED_OUT = -1712;

const byProfile = (create: (how: string) => string): string => `if profileText is "" then
        ${create("with default profile command commandText")}
      else
        ${create("with profile profileText command commandText")}
      end if`;

interface Opening {
  find?: string;
  create: string;
  /** Runs once the pane exists and must leave its session in `spawned`. */
  settle?: string;
}

const opening = ({ find = "", create, settle = "" }: Opening): string => `${escapeHandlers}

on run argv
  set commandText to item 1 of argv
  set profileText to item 2 of argv
  tell application "iTerm2"
${rememberFocus}
    set created to false
    set windowText to ""
    try
      ${find}
      ${create}
      set created to true
      ${settle}
      set answer to ${asString(`${OPENED}|`)} & (unique ID of spawned) & "|" & windowText
    on error errorText number errorNumber
      if created or errorNumber is ${EVENT_TIMED_OUT} then
        set answer to ${asString(`${MAYBE_OPENED}|`)} & my escaped(errorText)
      else
        set answer to ${asString(`${FAILED}|`)} & my escaped(errorText)
      end if
    end try
${restoreFocus}
    return answer
  end tell
end run`;

/** Arguments after the first two: left, top, right, bottom. Bounds iTerm2 will not take leave the window where it opened. */
export const OPEN_WINDOW = opening({
  create: byProfile(how => `set homeWindow to (create window ${how})`),
  settle: `set spawned to current session of homeWindow
      set windowText to (id of homeWindow) as text
      try
        set bounds of homeWindow to {(item 3 of argv) as integer, (item 4 of argv) as integer, (item 5 of argv) as integer, (item 6 of argv) as integer}
      end try`,
});

/** Argument after the first two: the window's id. */
export const OPEN_TAB = opening({
  find: `set homeWindow to missing value
      repeat with w in windows
        if ((id of w) as text) is (item 3 of argv) then set homeWindow to w
      end repeat
      if homeWindow is missing value then error "the window opened for this layout is gone"`,
  create: byProfile(how => `tell homeWindow to set homeTab to (create tab ${how})`),
  settle: "set spawned to current session of homeTab",
});

const splitting = (verb: string): string =>
  opening({
    find: `set neighbour to missing value
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            if (unique ID of s) is (item 3 of argv) then set neighbour to s
          end repeat
        end repeat
      end repeat
      if neighbour is missing value then error "the pane to split is gone"`,
    create: `${byProfile(how => `tell neighbour to set spawned to (${verb} ${how})`)}
      if spawned is missing value then error "iTerm2 did not split the pane"`,
  });

/** Argument after the first two: the UUID of the session to split. */
export const SPLIT_PANE = {
  vertical: splitting("split vertically"),
  horizontal: splitting("split horizontally"),
} as const;

/** Argument: the UUID of a session whose tab its window should show. */
export const SHOW_TAB = `on run argv
  tell application "iTerm2"
${rememberFocus}
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if (unique ID of s) is (item 1 of argv) then
            select t
${restoreFocus}
            return
          end if
        end repeat
      end repeat
    end repeat
  end tell
end run`;
