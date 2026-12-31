import { type Command, InvalidArgumentError } from "commander";
import { sessionMarksSchema, type MarksPatch } from "@titan-design/session-layout";

/** Commander gives `false` for a `--no-…` flag and leaves out what was not passed. */
export interface MarkOptions {
  group?: string | false;
  order?: number | false;
  star?: boolean;
  colour?: string | false;
  note?: string | false;
  tag?: string[];
  untag?: string[];
}

function parseGroup(text: string): string {
  if (text.trim() === "") throw new InvalidArgumentError("Use --no-group to clear it.");
  return text.trim();
}

function parseOrder(text: string): number {
  const order = text.trim() === "" ? NaN : Number(text);
  if (!Number.isFinite(order)) throw new InvalidArgumentError("Not a number.");
  return order;
}

function parseColour(text: string): string {
  if (!sessionMarksSchema.shape.colour.safeParse(text).success) throw new InvalidArgumentError("Not a #rrggbb colour.");
  return text;
}

function collectTag(text: string, tags: string[] = []): string[] {
  const tag = text.replace(/^#/, "");
  if (tag === "" || /\s/.test(tag)) throw new InvalidArgumentError("A tag is one word.");
  return [...tags, tag];
}

export const withMarkOptions = (command: Command): Command =>
  command
    .option("--group <name>", "put the session in a group", parseGroup)
    .option("--no-group", "clear the group")
    .option("--order <number>", "position within the group, lowest first", parseOrder)
    .option("--no-order", "clear the position")
    .option("--star", "star the session")
    .option("--no-star", "remove the star")
    .option("--colour <#rrggbb>", "set the colour", parseColour)
    .option("--no-colour", "clear the colour")
    .option("--note <text>", "replace the note")
    .option("--no-note", "clear the note")
    .option("--tag <tag>", "add a tag; repeatable", collectTag)
    .option("--untag <tag>", "remove a tag; repeatable", collectTag);

/** Null when no edit was asked for. */
export function marksPatch({ group, order, star, colour, note, tag, untag }: MarkOptions): MarksPatch | null {
  const patch: MarksPatch = {
    ...(group === undefined ? {} : { group: group || null }),
    ...(order === undefined ? {} : { order: order === false ? null : order }),
    ...(star === undefined ? {} : { starred: star }),
    ...(colour === undefined ? {} : { colour: colour || null }),
    ...(note === undefined ? {} : { note: note || "" }),
    ...(tag === undefined ? {} : { addTags: tag }),
    ...(untag === undefined ? {} : { removeTags: untag }),
  };
  return Object.keys(patch).length === 0 ? null : patch;
}
