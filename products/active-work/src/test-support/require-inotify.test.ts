import { describe, expect, it, vi } from 'vitest';

import { requireInotifyInstance } from './require-inotify.js';

const failingWith = (code: string) => (): never => {
  throw Object.assign(new Error(`${code}: watch`), { code });
};

describe('requireInotifyInstance', () => {
  it('names max_user_instances when the watch fails with EMFILE', () => {
    expect(() => requireInotifyInstance(failingWith('EMFILE'))).toThrow(
      /fs\.inotify\.max_user_instances/,
    );
  });

  it('passes any other watch failure through unchanged', () => {
    expect(() => requireInotifyInstance(failingWith('EACCES'))).toThrow(/^EACCES: watch$/);
  });

  it('closes the watcher it opens when the watch succeeds', () => {
    const close = vi.fn();
    requireInotifyInstance(() => ({ close }));

    expect(close).toHaveBeenCalledTimes(1);
  });
});
