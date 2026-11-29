'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, Search, Star, Clock, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { adminMenu, filterAdminMenu, interpreterMenu } from './Sidebar';
import type { UserRole } from '@/lib/types';
import type { AdminNavigationControls } from '@/hooks/useAdminNavigationPreferences';

interface MobileBottomNavProps {
  role: UserRole | string;
  adminNavigation?: AdminNavigationControls;
}

type MenuEntry = (typeof adminMenu)[number];

function matchesPath(pathname: string, item: MenuEntry) {
  return pathname === item.href ||
    (!item.exact && pathname.startsWith(item.href + '/'));
}

const ADMIN_PRIMARY = ['/admin', '/interpreters', '/recruitment', '/admin/roleplays'];
const INTERPRETER_PRIMARY = ['/dashboard', '/dashboard/roleplays', '/dashboard/calendar', '/dashboard/earnings'];

export function MobileBottomNav({ role, adminNavigation }: MobileBottomNavProps) {
  const pathname = usePathname();
  const [showMore, setShowMore] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const closePanelRef = useRef<HTMLButtonElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const firstMoreLinkRef = useRef<HTMLAnchorElement>(null);
  const isAdmin = role === 'admin';
  const items = isAdmin ? adminMenu : interpreterMenu;
  const primaryPaths = isAdmin ? ADMIN_PRIMARY : INTERPRETER_PRIMARY;
  const primary = primaryPaths
    .map((path) => items.find((item) => item.href === path))
    .filter((item): item is MenuEntry => Boolean(item));
  const secondary = items.filter((item) => !primaryPaths.includes(item.href));

  // The most specific route is the only selected item, including nested admin routes.
  const current = [...items]
    .filter((item) => matchesPath(pathname, item))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const secondaryActive = Boolean(current && secondary.some((item) => item.href === current.href));

  useEffect(() => {
    // Opening a link must not leave the floating menu over the destination.
    setShowMore(false);
    setQuery('');
  }, [pathname]);

  useEffect(() => {
    if (!showMore) return;
    if (isAdmin) closePanelRef.current?.focus({ preventScroll: true });
    else firstMoreLinkRef.current?.focus();
  }, [showMore, isAdmin]);

  const closeMore = () => {
    setShowMore(false);
    setQuery('');
    moreButtonRef.current?.focus();
  };

  useEffect(() => {
    if (!showMore) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowMore(false);
        setQuery('');
        moreButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [showMore]);

  const searching = isAdmin && Boolean(query.trim());
  const panelItems = searching ? filterAdminMenu(items, query) : secondary;
  const preferences = isAdmin ? adminNavigation : undefined;
  const favorites = (preferences?.favorites || []).flatMap((href) => items.filter((item) => item.href === href));
  const recent = (preferences?.recent || []).flatMap((href) => items.filter((item) => item.href === href && href !== current?.href && !preferences?.favorites.includes(href)));
  const sections = Array.from(new Set(panelItems.map((item) => item.section || 'Más opciones')));

  return (
    <nav
      data-mobile-bottom-nav
      aria-label={isAdmin ? 'Navegación administrativa' : 'Navegación principal'}
      className="fixed inset-x-0 bottom-0 z-50 border-t border-[var(--border)] bg-[var(--theme-nav)] text-[var(--foreground)] shadow-[0_-4px_24px_rgba(0,0,0,0.08)] backdrop-blur-md md:hidden pb-[env(safe-area-inset-bottom)]"
    >
      {showMore && (
        <>
          <button
            type="button"
            aria-label="Cerrar menú de navegación"
            className="fixed inset-0 z-0 bg-slate-950/55"
            onClick={closeMore}
          />
          <section
            id="mobile-more-panel"
            aria-label="Más secciones"
            className="absolute bottom-full left-3 right-3 z-10 mb-2 max-h-[min(70dvh,calc(100dvh-6rem-env(safe-area-inset-bottom)))] overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-[var(--theme-panel)] p-4 shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-[var(--foreground)]">Todas las secciones</h2>
              <button
                type="button"
                ref={closePanelRef}
                aria-label="Cerrar secciones"
                onClick={closeMore}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--theme-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-focus)]"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {isAdmin && (
              <div className="mb-4">
                <div className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border)] px-3 focus-within:ring-2 focus-within:ring-[var(--theme-focus)]">
                  <Search size={18} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
                  <input ref={searchRef} type="search" aria-label="Buscar funciones administrativas" placeholder="Buscar módulo…" value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-base text-[var(--foreground)] outline-none placeholder:text-[var(--text-secondary)] [&::-webkit-search-cancel-button]:appearance-none" />
                  {query && <button type="button" aria-label="Limpiar búsqueda" onClick={() => { setQuery(''); searchRef.current?.focus(); }} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--theme-hover)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)]"><X size={16} aria-hidden="true" /></button>}
                </div>
                {searching && <p role="status" className="mt-2 px-1 text-xs text-[var(--text-secondary)]">{panelItems.length} {panelItems.length === 1 ? 'resultado' : 'resultados'}</p>}
              </div>
            )}
            {searching && !panelItems.length && <p className="px-2 py-4 text-sm text-[var(--text-secondary)]">No encontramos módulos. Prueba con otro término.</p>}
            {preferences && !searching && (
              <div className="mb-4 border-b border-[var(--border)] pb-3">
                <h3 className="mb-2 flex items-center gap-2 px-2 text-xs font-semibold text-[var(--text-secondary)]"><Star size={16} aria-hidden="true" /> Favoritos ({favorites.length}/5)</h3>
                {!favorites.length && <p className="px-2 pb-2 text-xs text-[var(--text-secondary)]">Marca la estrella de un módulo para fijarlo aquí.</p>}
                {favorites.map((item) => (
                  <div key={item.href} className="flex items-center gap-1">
                    <Link href={item.href} onClick={closeMore} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 text-sm hover:bg-[var(--theme-hover)]"><item.icon size={18} aria-hidden="true" className="shrink-0" /><span>{item.label}</span></Link>
                    <button type="button" aria-label={'Quitar ' + item.label + ' de favoritos'} onClick={() => preferences.toggleFavorite(item.href)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--theme-warning)] hover:bg-[var(--theme-hover)]"><Star size={17} fill="currentColor" aria-hidden="true" /></button>
                  </div>
                ))}
                {recent.length > 0 && (
                  <>
                    <div className="mt-2 flex items-center gap-2 px-2 text-xs font-semibold text-[var(--text-secondary)]"><Clock size={16} aria-hidden="true" /><span className="flex-1">Recientes</span><button type="button" onClick={preferences.clearRecent} className="min-h-9 px-2 hover:text-[var(--foreground)]">Limpiar</button></div>
                    {recent.map((item) => <Link key={item.href} href={item.href} onClick={closeMore} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm hover:bg-[var(--theme-hover)]"><item.icon size={18} aria-hidden="true" className="shrink-0" /><span>{item.label}</span></Link>)}
                  </>
                )}
              </div>
            )}
            {sections.map((section) => (
              <div key={section} className="mb-4 last:mb-0">
                <h3 className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">{section}</h3>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {panelItems.filter((item) => (item.section || 'Más opciones') === section).map((item) => {
                    const Icon = item.icon;
                    const active = current?.href === item.href;
                    const favorite = Boolean(preferences?.favorites.includes(item.href));
                    return (
                      <div key={item.href} className="flex items-center gap-1">
                      <Link
                        key={item.href}
                        href={item.href}
                        ref={item.href === panelItems[0]?.href ? firstMoreLinkRef : undefined}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => { setShowMore(false); setQuery(''); }}
                        className={cn(
                          'flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors',
                          active ? 'bg-blue-500/10 text-[var(--theme-active)]' : 'text-[var(--text-secondary)] hover:bg-[var(--theme-hover)] hover:text-[var(--foreground)]'
                        )}
                      >
                        <Icon size={18} className="shrink-0" aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                      {preferences && <button type="button" aria-label={(favorite ? 'Quitar de favoritos: ' : 'Añadir a favoritos: ') + item.label} aria-pressed={favorite} disabled={!favorite && preferences.favorites.length >= 5} title={!favorite && preferences.favorites.length >= 5 ? 'Máximo de cinco favoritos' : undefined} onClick={() => preferences.toggleFavorite(item.href)} className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl hover:bg-[var(--theme-hover)] focus-visible:outline-2 focus-visible:outline-[var(--theme-focus)] disabled:opacity-30', favorite ? 'text-[var(--theme-warning)]' : 'text-[var(--text-secondary)]')}><Star size={17} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" /></button>}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </section>
        </>
      )}

      <div className="relative z-10 grid h-16 grid-cols-5 items-stretch gap-1 px-2">
        {primary.map((item) => {
          const Icon = item.icon;
          const active = current?.href === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              onClick={() => { setShowMore(false); setQuery(''); }}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 text-center text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-focus)]',
                active ? 'bg-blue-500/10 text-[var(--theme-active)]' : 'text-[var(--text-secondary)] hover:bg-[var(--theme-hover)] hover:text-[var(--foreground)]'
              )}
            >
              <Icon size={19} aria-hidden="true" />
              <span className="max-w-full truncate">{isAdmin && item.href === '/admin' ? 'Inicio' : item.label}</span>
            </Link>
          );
        })}
        <button
          ref={moreButtonRef}
          type="button"
          aria-label={showMore ? 'Ocultar más secciones' : 'Mostrar más secciones'}
          aria-expanded={showMore}
          aria-controls="mobile-more-panel"
          onClick={() => { if (showMore) closeMore(); else setShowMore(true); }}
          className={cn(
            'flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-focus)]',
            showMore || secondaryActive ? 'bg-blue-500/10 text-[var(--theme-active)]' : 'text-[var(--text-secondary)] hover:bg-[var(--theme-hover)] hover:text-[var(--foreground)]'
          )}
        >
          {showMore ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
          <span>Más</span>
        </button>
      </div>
    </nav>
  );
}
