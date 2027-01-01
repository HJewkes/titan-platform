import { isoDate } from '@titan-design/pm';
import { z } from 'zod';

/**
 * What a note is for. Actionable work becomes a task; these cover the durable
 * knowledge a session leaves behind that no task would carry: `process` (how to
 * work), `gotcha` (what bit us), `fyi` (context worth keeping), `decision`
 * (what we settled and why), `plan` (intended shape of work not yet broken into
 * tasks).
 *
 * `plan` was added after the fact, because eleven notes across three
 * initiatives had been written with it and the loader silently dropped every
 * one. A kind the corpus already uses is a kind, whatever the enum said.
 */
export const NoteKindSchema = z.enum(['process', 'gotcha', 'fyi', 'decision', 'plan']);

/**
 * Titles are slugified into filenames, so an unbounded one yields a path no
 * one can read, type, or safely check out on every filesystem.
 *
 * Enforced at write time only. The read path stays permissive so notes filed
 * before the bound existed still load — `doctor` surfaces those instead of the
 * loader dropping captured knowledge on the floor.
 */
export const NOTE_TITLE_MAX_LENGTH = 120;

/**
 * `read_if` is rendered beside the note's line in every bootstrap, so it has
 * to stay one short line. A longer or multi-line value is refused rather than
 * cut, because a truncated condition can say the opposite of the whole one.
 */
export const NOTE_READ_IF_MAX_LENGTH = 160;

export const NoteReadIfSchema = z
  .string()
  .trim()
  .min(1, { message: 'read_if must not be empty' })
  .max(NOTE_READ_IF_MAX_LENGTH, {
    message: `read_if must be at most ${NOTE_READ_IF_MAX_LENGTH} characters`,
  })
  .refine((value) => !/[\r\n]/.test(value), { message: 'read_if must be a single line' });

/** What a writer supplies for a note; `NoteFrontmatterSchema` is the permissive read side. */
export const NoteInputSchema = z.object({
  kind: NoteKindSchema,
  title: z
    .string()
    .min(1)
    .max(NOTE_TITLE_MAX_LENGTH, {
      message: `Title must be at most ${NOTE_TITLE_MAX_LENGTH} characters — it is slugified into the filename`,
    }),
  tags: z.array(z.string().min(1)).optional(),
  read_if: NoteReadIfSchema.optional(),
});

const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const isoTimestamp = z
  .string()
  .refine((value) => ISO_TIMESTAMP_REGEX.test(value) && !Number.isNaN(Date.parse(value)), {
    message: 'Must be a full ISO 8601 timestamp with a UTC offset',
  });

export const NoteFrontmatterSchema = z.object({
  kind: NoteKindSchema,
  title: z.string().min(1),
  created: isoDate,
  // Stamped by note.add; absent on notes filed before TP-6217.
  created_at: isoTimestamp.optional(),
  session: z.string().min(1).optional(),
  agent: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional(),
  read_if: NoteReadIfSchema.optional(),
});

export type NoteFrontmatter = z.infer<typeof NoteFrontmatterSchema>;
