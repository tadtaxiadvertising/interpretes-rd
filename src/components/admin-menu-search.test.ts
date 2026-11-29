import { describe, expect, it } from 'vitest';
import { adminMenu, filterAdminMenu } from './Sidebar';

const paths = (query: string) => filterAdminMenu(adminMenu, query).map((item) => item.href);

describe('admin menu search', () => {
  it('preserves the original catalog and its unique routes for blank searches', () => {
    expect(adminMenu).toHaveLength(24);
    expect(new Set(adminMenu.map((item) => item.href)).size).toBe(24);
    expect(new Set(adminMenu.map((item) => item.section)).size).toBe(9);
    expect(filterAdminMenu(adminMenu, '   ')).toEqual(adminMenu);
  });

  it('matches case and accents independently', () => {
    expect(paths('NOMINA')).toEqual(['/payroll']);
    expect(paths('grabacion')).toEqual(['/admin/roleplays/studio']);
  });

  it('searches by section and familiar synonyms', () => {
    expect(paths('gestion comercial')).toEqual([
      '/admin/clients',
      '/admin/companies',
      '/admin/accounts',
      '/admin/platforms',
    ]);
    expect(paths('candidatos')).toEqual(['/recruitment']);
    expect(paths('en vivo')).toEqual(['/admin/monitoring']);
    expect(paths('asignación masiva')).toEqual(['/admin/roleplays/new']);
    expect(paths('cola de evaluaciones')).toEqual(['/admin/roleplays/queue']);
  });

  it('requires all words, regardless of order', () => {
    expect(paths('manual registro')).toEqual(['/admin/production/manual']);
    expect(paths('nomina inexistente')).toEqual([]);
  });

  it('never exposes modules outside the supplied navigation catalog', () => {
    const allowed = adminMenu.filter((item) => item.href === '/admin');
    expect(filterAdminMenu(allowed, 'nomina')).toEqual([]);
    expect(filterAdminMenu(allowed, 'inicio')).toEqual(allowed);
  });
});
