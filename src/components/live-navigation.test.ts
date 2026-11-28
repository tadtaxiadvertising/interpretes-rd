import { describe, expect, it } from 'vitest';
import { adminMenu, interpreterMenu } from './Sidebar';

describe('Retired Live workspace navigation', () => {
  it('does not expose Live in administrator or interpreter menus', () => {
    for (const menu of [adminMenu, interpreterMenu]) {
      expect(menu.some(item => item.href === '/live' || item.href.startsWith('/live/'))).toBe(false);
    }
  });
});
