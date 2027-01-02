import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CacheBlobTable, type Db } from '@titan-design/store-sqlite';

import { ValidationError } from '../errors.js';
import { atomicWrite } from '../utils/fs-atomic.js';

const TEXT_EXTENSIONS = new Set(['.md', '.txt']);
const EXTRACTOR = 'plain-text';
const EXTRACTOR_VERSION = '1';

interface IngestResult {
  contentHash: string;
  extractedPath: string;
  noop: boolean;
}

function frontmatterFor(sourceFile: string, contentHash: string): string {
  return [
    '---',
    `source_file: ${sourceFile}`,
    `content_hash: ${contentHash}`,
    `extractor: ${EXTRACTOR}`,
    `extractor_version: ${EXTRACTOR_VERSION}`,
    '---',
    '',
  ].join('\n');
}

async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

// `<stem>.md` comes first so a source with no collision keeps the path it already has.
function candidateName(sourceFile: string, attempt: number): string {
  if (attempt === 0) return `${path.basename(sourceFile, path.extname(sourceFile))}.md`;
  return attempt === 1 ? `${sourceFile}.md` : `${sourceFile}.${attempt}.md`;
}

/** The first candidate that is unused or already holds this source's extraction. */
async function claimExtractedPath(extractedDir: string, sourceFile: string) {
  const owner = `---\nsource_file: ${sourceFile}\n`;
  for (let attempt = 0; ; attempt += 1) {
    const extractedPath = path.join(extractedDir, candidateName(sourceFile, attempt));
    const current = await readIfPresent(extractedPath);
    if (current === undefined || current.startsWith(owner)) return { extractedPath, current };
  }
}

/**
 * Content-address a source's bytes into `cache_blob` and extract its text to
 * `sources/extracted/<stem>.md`, or a longer name when another source holds that one.
 * The original is never moved or modified.
 */
export async function ingestSource(input: {
  initiativeDir: string;
  file: string;
  db: Db;
}): Promise<IngestResult> {
  const extension = path.extname(input.file).toLowerCase();
  if (!TEXT_EXTENSIONS.has(extension)) {
    throw new ValidationError(
      `Cannot ingest ${path.basename(input.file)}: only .md and .txt sources are supported`,
    );
  }
  const bytes = await fs.readFile(input.file);
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  new CacheBlobTable(input.db).put({ namespace: 'source', model: 'original', contentHash }, bytes);

  const sourceFile = path.basename(input.file);
  const extractedDir = path.join(input.initiativeDir, 'sources', 'extracted');
  const { extractedPath, current } = await claimExtractedPath(extractedDir, sourceFile);
  const header = frontmatterFor(sourceFile, contentHash);
  // A header match means this hash and extractor version are already extracted.
  if (current?.startsWith(header)) return { contentHash, extractedPath, noop: true };

  await fs.mkdir(extractedDir, { recursive: true });
  await atomicWrite(extractedPath, header + bytes.toString('utf8'));
  return { contentHash, extractedPath, noop: false };
}
