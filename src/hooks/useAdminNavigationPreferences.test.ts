import { describe, expect, it } from 'vitest';
import { activeNavigationRoute, recordRecent, sanitizeNavigationPreferences } from './useAdminNavigationPreferences';

const routes = [
  { href: '/admin', exact: true, section: 'Resumen' },
  { href: '/admin/roleplays', section: 'Capacitación' },
  { href: '/admin/roleplays/studio', section: 'Capacitación' },
  ...['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ href: '/' + name, section: 'Operaciones' })),
];

describe('admin navigation preferences', () => {
  it('matches the deepest known module rather than a misleading prefix', () => {
    expect(activeNavigationRoute('/admin/roleplays/studio/123', routes)).toBe('/admin/roleplays/studio');
    expect(activeNavigationRoute('/admin/roleplays-other', routes)).toBeUndefined();
    expect(activeNavigationRoute('/admin/unknown', routes)).toBeUndefined();
    expect(activeNavigationRoute('/admin', routes)).toBe('/admin');
  });

  it('validates stored routes, removes duplicates and bounds the lists', () => {
    const value = sanitizeNavigationPreferences({
      favorites: ['https://example.com', '/a', '/a', '/b', '/c', '/d', '/e', '/f'],
      recent: ['/f', '/e', '/d', '/c', '/b', '/unlisted'],
      expanded: ['Unknown', 'Operaciones', 'Operaciones'],
    }, routes);
    expect(value).toEqual({ favorites: ['/a', '/b', '/c', '/d', '/e'], recent: ['/f', '/e', '/d', '/c'], expanded: ['Operaciones'] });
  });

  it('ignores malformed stored preference values', () => {
    const expected = { favorites: [], recent: [], expanded: [] };
    expect(sanitizeNavigationPreferences(null, routes)).toEqual(expected);
    expect(sanitizeNavigationPreferences({ favorites: 'bad', recent: [null, 7], expanded: false }, routes)).toEqual(expected);
  });

  it('moves the visited module to the front without duplicates', () => {
    const initial = { favorites: ['/a'], recent: ['/a', '/b', '/c', '/d'], expanded: ['Operaciones'] };
    expect(recordRecent(initial, '/c')).toEqual({ ...initial, recent: ['/c', '/a', '/b', '/d'] });
    expect(recordRecent(initial, '/e').recent).toEqual(['/e', '/a', '/b', '/c']);
    expect(recordRecent(initial, '/a')).toBe(initial);
  });
});
