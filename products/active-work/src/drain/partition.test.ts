import { extractSignature, hasErrorSignal } from '@titan-design/cluster';
import { describe, expect, it } from 'vitest';

import { ANCHOR_CONFIGS, toolTypeFor } from './partition.js';

describe('ANCHOR_CONFIGS for Bash test-runner summaries', () => {
  it.each(['5 passed; 0 failed', '0 failed | 3 passed'])(
    'gives no error signal for a zero-failure summary: %s',
    (summary) => {
      const signature = extractSignature('Bash', `Running...\n${summary}\ndone`, ANCHOR_CONFIGS);

      expect(signature.anchored).toBe(false);
      expect(hasErrorSignal('Bash', summary, ANCHOR_CONFIGS)).toBe(false);
    },
  );

  it.each(['5 passed; 1 failed', '5 passed; 10 failed', '20 failed | 3 passed'])(
    'anchors a summary that reports failures: %s',
    (summary) => {
      const signature = extractSignature('Bash', `Running...\n${summary}\ndone`, ANCHOR_CONFIGS);

      expect(signature.anchorLine).toBe(summary);
      expect(signature.anchored).toBe(true);
      expect(hasErrorSignal('Bash', summary, ANCHOR_CONFIGS)).toBe(true);
    },
  );
});

describe('toolTypeFor', () => {
  it('routes Bash to Bash', () => {
    expect(toolTypeFor('Bash')).toBe('Bash');
  });

  it('routes Read to Read', () => {
    expect(toolTypeFor('Read')).toBe('Read');
  });

  it('routes Edit and MultiEdit to Edit', () => {
    expect(toolTypeFor('Edit')).toBe('Edit');
    expect(toolTypeFor('MultiEdit')).toBe('Edit');
  });

  it('routes an unrecognized tool name to generic', () => {
    expect(toolTypeFor('Glob')).toBe('generic');
    expect(toolTypeFor('SomeFutureTool')).toBe('generic');
  });
});
