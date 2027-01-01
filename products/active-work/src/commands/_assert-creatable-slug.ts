import { validateSlug } from '../utils/slug.js';
import { ValidationError } from '../errors.js';
import { RESERVED_MINER_KEYS } from './_miner-redact.js';

/** Every command that puts an initiative under a new name must pass it through here (TP-6050). */
export function assertCreatableSlug(slug: string, label = 'slug'): void {
  const check = validateSlug(slug);
  if (!check.ok) {
    throw new ValidationError(`Invalid ${label} "${slug}": ${check.error}`);
  }
  if (RESERVED_MINER_KEYS.has(slug)) {
    throw new ValidationError(`Invalid ${label} "${slug}": reserved as a miner report key`);
  }
}
