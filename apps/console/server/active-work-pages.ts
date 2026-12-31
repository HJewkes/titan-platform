import { EXIT } from "@titan-design/registry";
import { failure, type ActiveWork, type ReadResult } from "./active-work.js";

/** active-work rescans the whole tree for every page, so one page is asked to hold a tree and the cursor covers a larger one. */
const PAGE_ROWS = 5_000;

type PagedRead = "note.list" | "source.list";

interface Page<T> {
  rows: T[];
  truncated?: boolean | undefined;
  next_cursor?: string | null | undefined;
}

/** Follows the cursor to the end. A file edited between two pages can shift a row onto both, so rows are kept once by id. */
async function everyRow<T extends { id: string }>(command: PagedRead, readPage: (args: Record<string, unknown>) => Promise<Page<T>>): Promise<T[]> {
  const byId = new Map<string, T>();
  let cursor: string | null | undefined;
  do {
    const page = await readPage({ all_initiatives: true, limit: PAGE_ROWS, ...(cursor ? { cursor } : {}) });
    for (const row of page.rows) byId.set(row.id, row);
    cursor = page.next_cursor;
    if (page.truncated && !cursor) throw failure(`active-work ${command} cut its answer and gave no cursor for the rest`, EXIT.SOFTWARE);
  } while (cursor);
  return [...byId.values()];
}

/** Every note in every initiative. */
export function readEveryNote(activeWork: ActiveWork): Promise<ReadResult<"note.list">["notes"]> {
  return everyRow("note.list", async (args) => {
    const { notes, ...page } = await activeWork.read("note.list", args);
    return { rows: notes, ...page };
  });
}

/** Every top-level source in every initiative. */
export function readEverySource(activeWork: ActiveWork): Promise<ReadResult<"source.list">["sources"]> {
  return everyRow("source.list", async (args) => {
    const { sources, ...page } = await activeWork.read("source.list", args);
    return { rows: sources, ...page };
  });
}
