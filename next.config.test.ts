import { afterEach, describe, expect, it, vi } from 'vitest';
import config from './next.config';

afterEach(() => vi.unstubAllEnvs());

describe('Retired Live workspace Content Security Policy', () => {
  it.each(['', 'true', 'false', '1', 'TRUE', 'yes'])(
    'keeps model download permissions retired with legacy flag %s',
    async (flag) => {
      vi.stubEnv('NEXT_PUBLIC_LIVE_WHISPER_PILOT_ENABLED', flag);
      const rules = await config.headers?.();
      expect(rules).toBeDefined();
      expect(rules?.some(rule => rule.source.includes('/live') || rule.source.includes('live-whisper'))).toBe(false);
      const policies = rules?.flatMap(rule => rule.headers)
        .filter(header => header.key.toLowerCase() === 'content-security-policy')
        .map(header => header.value) ?? [];
      expect(policies.length).toBeGreaterThan(0);
      for (const policy of policies) {
        expect(policy).not.toMatch(/huggingface\.co|hf\.co|xethub\.hf\.co/);
      }
    },
  );
});
