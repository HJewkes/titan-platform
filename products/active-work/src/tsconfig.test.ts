import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CONFIG = fileURLToPath(new URL('../tsconfig.json', import.meta.url));

describe('active-work tsconfig', () => {
  it('type-checks the package with noUncheckedIndexedAccess on', () => {
    // The resolved options, so an override here or in the base it extends both show.
    const parsed = ts.getParsedCommandLineOfConfigFile(CONFIG, undefined, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    });

    expect(parsed?.options.noUncheckedIndexedAccess).toBe(true);
  });
});
