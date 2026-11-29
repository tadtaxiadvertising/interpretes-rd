'use client';

import { useEffect, useState } from 'react';

const MAX_FAVORITES = 5;
const MAX_RECENT = 4;

type MenuRoute = { href: string; exact?: boolean; section?: string };

export interface AdminNavigationPreferences {
  favorites: string[];
  recent: string[];
  expanded: string[];
}

export interface AdminNavigationControls extends AdminNavigationPreferences {
  toggleFavorite: (href: string) => void;
  toggleSection: (section: string) => void;
  clearRecent: () => void;
}

const empty = (): AdminNavigationPreferences => ({ favorites: [], recent: [], expanded: [] });

function validList(value: unknown, allowed: Set<string>, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && allowed.has(item)))].slice(0, max);
}

export function sanitizeNavigationPreferences(value: unknown, routes: MenuRoute[]): AdminNavigationPreferences {
  if (!value || typeof value !== 'object') return empty();
  const input = value as Partial<AdminNavigationPreferences>;
  const hrefs = new Set(routes.map((item) => item.href));
  const sections = new Set(routes.flatMap((item) => item.section ? [item.section] : []));
  return {
    favorites: validList(input.favorites, hrefs, MAX_FAVORITES),
    recent: validList(input.recent, hrefs, MAX_RECENT),
    expanded: validList(input.expanded, sections, sections.size),
  };
}

export function activeNavigationRoute(pathname: string, routes: MenuRoute[]): string | undefined {
  return routes.filter((item) => pathname === item.href || (!item.exact && pathname.startsWith(item.href + '/')))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

export function recordRecent(preferences: AdminNavigationPreferences, href: string): AdminNavigationPreferences {
  if (preferences.recent[0] === href) return preferences;
  return { ...preferences, recent: [href, ...preferences.recent.filter((item) => item !== href)].slice(0, MAX_RECENT) };
}

export function useAdminNavigationPreferences(scope: string | undefined, pathname: string, routes: MenuRoute[]): AdminNavigationControls | undefined {
  const key = scope ? 'admin-navigation-v1:' + scope : undefined;
  const [snapshot, setSnapshot] = useState<{ key: string; value: AdminNavigationPreferences } | null>(null);
  const active = activeNavigationRoute(pathname, routes);

  useEffect(() => {
    if (!key) { setSnapshot(null); return; }
    let value = empty();
    try { value = sanitizeNavigationPreferences(JSON.parse(window.localStorage.getItem(key) || 'null'), routes); } catch { /* Storage unavailable or malformed. */ }
    setSnapshot({ key, value });
  }, [key, routes]);

  useEffect(() => {
    if (!key || !active) return;
    setSnapshot((previous) => {
      if (!previous || previous.key !== key) return previous;
      const value = recordRecent(previous.value, active);
      return value === previous.value ? previous : { key, value };
    });
  }, [key, active]);

  useEffect(() => {
    if (!key || snapshot?.key !== key) return;
    try { window.localStorage.setItem(key, JSON.stringify(snapshot.value)); } catch { /* Keep navigation usable without storage. */ }
  }, [key, snapshot]);

  if (!key || snapshot?.key !== key) return undefined;

  const update = (transform: (value: AdminNavigationPreferences) => AdminNavigationPreferences) => {
    setSnapshot((previous) => previous?.key === key ? { key, value: transform(previous.value) } : previous);
  };

  return {
    ...snapshot.value,
    toggleFavorite: (href) => {
      if (!routes.some((item) => item.href === href)) return;
      update((value) => {
        if (value.favorites.includes(href)) return { ...value, favorites: value.favorites.filter((item) => item !== href) };
        if (value.favorites.length >= MAX_FAVORITES) return value;
        return { ...value, favorites: [...value.favorites, href] };
      });
    },
    toggleSection: (section) => {
      if (!routes.some((item) => item.section === section)) return;
      update((value) => ({ ...value, expanded: value.expanded.includes(section) ? value.expanded.filter((item) => item !== section) : [...value.expanded, section] }));
    },
    clearRecent: () => update((value) => ({ ...value, recent: [] })),
  };
}
