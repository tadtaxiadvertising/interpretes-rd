// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StudioProductionPanel from './StudioProductionPanel';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) =>
    <a href={href} {...props}>{children}</a>,
}));
vi.mock('@/lib/roleplay-studio/production-tracking', () => ({
  productionStatus: (key: string) =>
    ['created', 'unconfirmed', 'transferred', 'verified'].includes(key) ? key : undefined,
}));
afterEach(cleanup);

const parts = Array.from({ length: 6 }, (_, index) => ({
  key: String(index + 1), number: index + 1, first: index * 10 + 1, last: index * 10 + 10,
}));
function setup(overrides: Partial<ComponentProps<typeof StudioProductionPanel>> = {}) {
  const props: ComponentProps<typeof StudioProductionPanel> = {
    parts,
    activeProductionKeys: new Map([['1', 'created'], ['2', 'unconfirmed'], ['3', 'transferred'], ['4', 'verified'], ['6', 'new']]),
    preparedPartKey: null,
    localOnly: true,
    disabled: false,
    onSelectPart: vi.fn(),
    onConfirmNavigation: vi.fn(() => false),
    ...overrides,
  };
  return { props, ...render(<StudioProductionPanel {...props}/>) };
}

describe('production package guidance', () => {
  it('recommends only a known, untouched package, never an unknown or attempted one', () => {
    const { props } = setup();
    const summary = screen.getByRole('status', { name: 'Resumen de producción' });
    expect(summary.textContent).toContain('5 de 6 partes');
    expect(summary.textContent).toContain('1 pendientes de procesar');
    expect(summary.textContent).toContain('0 listos para asignar');
    expect(summary.textContent).toContain('1 transferidos al formulario');
    expect(summary.textContent).toContain('1 verificados');
    expect(summary.textContent).toContain('1 confirmados');
    expect(summary.textContent).toContain('1 con estado pendiente por confirmar');
    expect(screen.getByText(/1 parte sin seguimiento/)).toBeTruthy();
    expect(screen.getByText(/Creación confirmada|Pendiente por confirmar/)).toBeTruthy();
    expect(summary.textContent).toContain('transferidos al formulario');
    expect(screen.getByText(/verificados|Verificado/)).toBeTruthy();
    expect(screen.getByText(/Revisa tus sesiones/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Seleccionar parte 5' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Elegir siguiente parte pendiente (6)' }));
    expect(props.onSelectPart).toHaveBeenCalledExactlyOnceWith('6');
  });

  it('shows every part in order without recommending or selecting an unknown identity', () => {
    setup({ selectedPartKey: '5', preparedPartKey: '5' });
    const region = within(screen.getByRole('region', { name: 'Seguimiento de producción' }));
    const rows = region.getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    expect(rows.map(row => row.textContent?.match(/Parte (\d+)/)?.[1])).toEqual(['1', '2', '3', '4', '5', '6']);
    const unknown = within(rows[4]);
    expect(unknown.getByText('Estado desconocido')).toBeTruthy();
    expect(unknown.getByText('Seleccionada')).toBeTruthy();
    expect(unknown.getByText('Paquete disponible sin seguimiento')).toBeTruthy();
    expect(unknown.queryByRole('button')).toBeNull();
    expect(region.queryByRole('button', { name: /Elegir siguiente parte pendiente/ })).toBeNull();
  });

  it('does not imply completion when only attempted or unknown parts remain', () => {
    setup({ activeProductionKeys: new Map([['1', 'created'], ['2', 'unconfirmed'], ['3', 'transferred']]) });
    expect(screen.getByText(/No hay otra parte pendiente identificada/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Elegir siguiente parte pendiente/ })).toBeNull();
    expect(screen.getAllByText('Estado desconocido')).toHaveLength(3);
  });

  it.each(['6', '1', '2', '5'])('does not recommend another part while package %s is prepared', preparedPartKey => {
    setup({ preparedPartKey });
    expect(screen.queryByRole('button', { name: /Elegir siguiente parte pendiente/ })).toBeNull();
    expect(screen.getByText(/Hay un paquete listo para asignar/)).toBeTruthy();
    if (preparedPartKey === '6') {
      expect(screen.getByText(/Preparado/)).toBeTruthy();
      expect(screen.getByRole('status', { name: 'Resumen de producción' }).textContent).toContain('0 pendientes de procesar · 1 listo');
    }
    if (preparedPartKey === '1') expect(screen.getByText(/Creación confirmada/)).toBeTruthy();
    if (preparedPartKey === '2') expect(screen.getByText(/Intento sin confirmar/)).toBeTruthy();
    if (preparedPartKey === '1' || preparedPartKey === '2') expect(screen.getByText(/paquete listo/)).toBeTruthy();
  });

  it.each([['3', 'transferidos · verificados'], ['4', 'transferidos · verificados']])('counts a newly prepared transient part %s only once', (preparedPartKey, expectedCounts) => {
    setup({ preparedPartKey });
    const summary = screen.getByRole('status', { name: 'Resumen de producción' });
    expect(summary.textContent).toContain('1 listos para asignar');
    expect(screen.getByText(/Preparado/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Elegir siguiente parte pendiente/ })).toBeNull();
  });

  it('distinguishes confirmed creation progress from selected and prepared parts', () => {
    setup({selectedPartKey:'2',preparedPartKey:'6'});
    const bar=screen.getByRole('progressbar',{name:'Partes con creación confirmada'});
    expect(bar.getAttribute('value')).toBe('1');
    expect(bar.getAttribute('max')).toBe('6');
    expect(screen.getByRole('button',{name:'Seleccionar parte 2'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button',{name:'Seleccionar parte 6'}).getAttribute('aria-pressed')).toBe('false');
  });
  it('allows deliberate manual selection while preserving guarded navigation', () => {
    const { props } = setup({ preparedPartKey: '6' });
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar parte 2' }));
    expect(props.onSelectPart).toHaveBeenCalledExactlyOnceWith('2');
    expect(fireEvent.click(screen.getByRole('link', { name: /Consultar sesiones existentes/ }))).toBe(false);
    expect(props.onConfirmNavigation).toHaveBeenCalledOnce();
  });

  it('offers a safe new-tab lookup for uncertain attempts without invoking editor navigation', () => {
    const { props } = setup({ preparedPartKey: '6' });
    const link = screen.getByRole('link', { name: /Ver sesiones existentes en una nueva pestaña/ });
    expect(link.getAttribute('href')).toBe('/admin/roleplays');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText(/eso no significa que la creación haya fallado/)).toBeTruthy();
    // Prevent jsdom navigation while checking the editor callback is untouched.
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(props.onConfirmNavigation).not.toHaveBeenCalled();
    expect(props.onSelectPart).not.toHaveBeenCalled();
    expect(screen.getByText(/Preparado/)).toBeTruthy();
  });

  it('does not show uncertainty-specific lookup when there is no uncertain attempt', () => {
    setup({ activeProductionKeys: new Map([['1', 'created'], ['6', 'new']]) });
    expect(screen.queryByRole('link', { name: /Ver sesiones existentes en una nueva pestaña/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Consultar sesiones existentes/ })).toBeTruthy();
  });

  it('keeps selection disabled during an operation', () => {
    const { props } = setup({ disabled: true });
    const region = within(screen.getByRole('region', { name: 'Seguimiento de producción' }));
    for (const button of region.getAllByRole('button')) {
      expect(button).toHaveProperty('disabled', true);
      fireEvent.click(button);
    }
    expect(props.onSelectPart).not.toHaveBeenCalled();
  });

  it('offers the same explicit pending-part navigation in server mode', () => {
    const { props } = setup({ localOnly: false });
    expect(screen.getByText(/Preparación en servidor/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Seleccionar parte 5' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Elegir siguiente parte pendiente (6)' }));
    expect(props.onSelectPart).toHaveBeenCalledExactlyOnceWith('6');
  });
  it('does not recommend a second server part while a package is prepared', () => {
    setup({ localOnly: false, preparedPartKey: '6' });
    expect(screen.queryByRole('button', { name: /Elegir siguiente parte pendiente/ })).toBeNull();
    expect(screen.getByText(/Hay un paquete listo para asignar/)).toBeTruthy();
  });
});
