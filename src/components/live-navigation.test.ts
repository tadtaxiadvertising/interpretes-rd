import { describe, expect, it } from 'vitest';
import { adminMenu, interpreterMenu } from './Sidebar';

describe('Retired Live workspace navigation', () => {
  it('does not expose retired /live in administrator or interpreter menus', () => {
    for (const menu of [adminMenu, interpreterMenu]) {
      expect(menu.some(item => item.href === '/live' || item.href.startsWith('/live/'))).toBe(false);
    }
  });
  it('exposes the protected monitoring workspace only to administrators', () => {
    expect(adminMenu.find(item => item.href === '/admin/monitoring')?.label).toBe('Intérpretes en vivo');
    expect(interpreterMenu.some(item => item.href === '/admin/monitoring')).toBe(false);
  });
});
