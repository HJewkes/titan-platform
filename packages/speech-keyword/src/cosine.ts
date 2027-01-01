function assertSameLength(a: ArrayLike<number>, b: ArrayLike<number>): void {
  if (a.length !== b.length) throw new Error(`embeddings differ in length: ${a.length} and ${b.length}`);
}

// A NaN score compares false against any threshold, so a broken embedding would read as "a different speaker".
function assertFinite(v: ArrayLike<number>): void {
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) throw new Error(`embedding has a non-finite component at index ${i}`);
  }
}

function norm(v: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
  return Math.sqrt(sum);
}

/** Cosine similarity in [-1, 1]; 0 when either vector is all zeros. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  assertSameLength(a, b);
  assertFinite(a);
  assertFinite(b);
  const denominator = norm(a) * norm(b);
  if (denominator === 0) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot / denominator;
}

/**
 * An enrolment: the mean of the L2-normalised embeddings, so a loud or long utterance with a large raw norm does not
 * outweigh the others. Score a new utterance against it with `cosine`.
 */
export function enrol(embeddings: readonly ArrayLike<number>[]): Float32Array {
  const [first] = embeddings;
  if (first === undefined) throw new Error("enrol needs at least one embedding");
  const mean = new Float32Array(first.length);
  for (const embedding of embeddings) {
    assertSameLength(first, embedding);
    assertFinite(embedding);
    const length = norm(embedding);
    if (length === 0) throw new Error("enrol cannot normalise an all-zero embedding");
    for (let i = 0; i < mean.length; i++) mean[i]! += embedding[i]! / length / embeddings.length;
  }
  return mean;
}
