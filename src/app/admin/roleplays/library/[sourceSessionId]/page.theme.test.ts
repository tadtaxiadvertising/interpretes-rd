// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(process.cwd(), 'src/app/admin/roleplays/library/[sourceSessionId]/page.tsx'), 'utf8');
const controls = readFileSync(resolve(process.cwd(), 'src/app/admin/roleplays/library/[sourceSessionId]/LibraryPlaybackGroup.tsx'), 'utf8');

describe('library preview semantic theme styling', () => {
  it('avoids fixed dark-only colors and uses shared semantic surfaces and actions', () => {
    expect(source).not.toMatch(/(?:text|bg|border)-(?:white|gray-\d+|slate-\d+|blue-\d+|amber-\d+)/);
    for (const token of ['--foreground', '--text-secondary', '--theme-panel', '--theme-surface-muted', '--theme-warning', '--theme-link', '--theme-focus']) {
      expect(source).toContain('var(' + token + ')');
    }
    expect(source).toContain('theme-action-primary inline-flex min-h-11');
  });
  it('keeps native review controls and scenario focus theme-aware', () => {
    expect(source).toContain('focus:outline-[var(--theme-focus)]');
    expect(source).toContain('controls preload="none"');
    expect(controls).toContain('focus-visible:outline-[var(--theme-focus)]');
    expect(controls).toContain('accent-[var(--theme-link)]');
    expect(controls).toContain('bg-[var(--theme-control-bg)]');
    expect(controls).toContain('text-[var(--theme-control-text)]');
  });
});
