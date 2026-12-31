import { createHash } from "node:crypto";
import type { PutFileRequest } from "./port-types.js";
import type { GitHubWire, RepoSlug, WriteResult } from "./port-types.js";
import { checkPath, checkRef, checkSha } from "./validate.js";

/** A write whose precondition no longer holds, such as a blob that changed under an edit. */
export class GitHubConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubConflictError";
  }
}

/** A file the contents API names but does not inline, as any over 1 MB; its blob sha still identifies the bytes. */
export class NotInlinedError extends Error {
  constructor(
    path: string,
    encoding: string,
    readonly blobSha: string | undefined,
  ) {
    super(`${path} is ${encoding}-encoded; only files GitHub returns inline are supported`);
    this.name = "NotInlinedError";
  }
}

const gitBlobSha = (content: string): string => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");

/** The branch's blob and whether it already holds `content`; a file too large to inline is compared by git blob id. */
async function currentBlob(wire: GitHubWire, repo: RepoSlug, { path, branch, content }: PutFileRequest): Promise<{ blobSha: string; unchanged: boolean } | null> {
  try {
    const file = await wire.getContent(repo, path, branch);
    return file && { blobSha: file.blobSha, unchanged: file.content === content };
  } catch (error) {
    if (!(error instanceof NotInlinedError) || error.blobSha === undefined) throw error;
    return { blobSha: error.blobSha, unchanged: error.blobSha === gitBlobSha(content) };
  }
}

export function checkPutFile(request: PutFileRequest): PutFileRequest {
  checkPath(request.path);
  checkRef("branch", request.branch);
  if (request.expectedBlobSha !== null) checkSha("expectedBlobSha", request.expectedBlobSha);
  return request;
}

export async function putFile(wire: GitHubWire, repo: RepoSlug, request: PutFileRequest): Promise<WriteResult<{ blobSha: string }>> {
  const current = await currentBlob(wire, repo, request);
  if (current?.unchanged) return { blobSha: current.blobSha, done: false, skipped: "unchanged" };
  const currentSha = current?.blobSha ?? null;
  if (currentSha !== request.expectedBlobSha) {
    throw new GitHubConflictError(`${request.path} on ${request.branch} is blob ${currentSha ?? "absent"}, expected ${request.expectedBlobSha ?? "absent"}`);
  }
  const written = await wire.putContent(repo, request);
  return { blobSha: written.blobSha, done: true };
}
