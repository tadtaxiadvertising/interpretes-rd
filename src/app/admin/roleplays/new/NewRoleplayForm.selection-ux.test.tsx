// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewRoleplayForm from './NewRoleplayForm';

vi.mock('next/link', () => ({
  default: ({ href, children, target, rel }: { href: string; children: ReactNode; target?: string; rel?: string }) =>
    <a href={href} target={target} rel={rel}>{children}</a>,
}));
vi.mock('./ScenarioCard', () => ({
  ScenarioCard: ({ scenario }: { scenario: { title: string } }) =>
    <div data-testid="scenario-card">{scenario.title || 'Sin título'}</div>,
}));

const interpreters = [
  { id: 1, name: 'María García', externalId: 'INT-101', emailCorporativo: 'maria@ejemplo.test', status: 'Activo' },
  { id: 2, name: 'Luis Pérez', externalId: 'INT-202', emailCorporativo: 'luis@ejemplo.test', status: 'Activo' },
];
const candidates = [
  { id: 11, name: 'Ana Guzmán', email: 'ana@ejemplo.test' },
  { id: 12, name: 'Rosa Moreno', email: 'rosa@ejemplo.test' },
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Crear roleplay: selección y resumen simplificados', () => {
  it('refleja el requisito de apertura y la ruta prevista sin iniciar una publicación', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} openingAssignmentEnabled directUploadEnabled />);
    const review = within(screen.getByRole('region', { name: 'Resumen de asignación' }));
    const opening = screen.getByRole('checkbox', { name: 'Requerir protocolo de apertura bilingüe' });
    expect(review.getByText('Obligatoria para este ejercicio')).toBeTruthy();
    expect(review.getByText('Subida directa privada')).toBeTruthy();
    fireEvent.click(opening);
    expect(review.getByText('No requerida en este ejercicio')).toBeTruthy();
    expect(review.getByText('Envío de archivos al servidor')).toBeTruthy();
    fireEvent.click(opening);
    fireEvent.click(screen.getByRole('button', { name: 'Candidato', exact: true }));
    expect(review.getByText('Obligatoria para este ejercicio')).toBeTruthy();
    expect(review.getByText('Envío de archivos al servidor')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('distingue la apertura obligatoria de una plantilla y la reutilización del audio', () => {
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} openingAssignmentEnabled directUploadEnabled
      librarySource={{id:'fixture-template',fingerprint:'a'.repeat(64),audioKind:'private',requiresOpening:true,
        scenarios:[{title:'Consulta médica',durationLimitSec:120,scriptPrompt:null}]}} />);
    const review = within(screen.getByRole('region', { name: 'Resumen de asignación' }));
    expect(review.getByText('Obligatoria por la plantilla')).toBeTruthy();
    expect(review.getByText('Reutilizar audio de la biblioteca')).toBeTruthy();
    expect(review.getByText('No se requiere una nueva carga.')).toBeTruthy();
    const opening = screen.getByRole('checkbox', { name: 'Requerir protocolo de apertura bilingüe' }) as HTMLInputElement;
    expect(opening.checked).toBe(true);
    expect(opening.disabled).toBe(true);
  });

  it('no presenta una configuración de apertura deshabilitada como una autorización', () => {
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} />);
    const review = within(screen.getByRole('region', { name: 'Resumen de asignación' }));
    expect(review.getByText('Configuración no habilitada')).toBeTruthy();
    expect(review.getByText('Envío de archivos al servidor')).toBeTruthy();
  });

  it.each([0, 1])('informa las omisiones confirmadas (%i) sin ofrecer el listado como invitación', async (skipped) => {
    const fetchSpy = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => ({
      ok: true, status: 200,
      json: async () => init?.method === 'POST'
        ? { success: true, data: { bulk: true, createdCount: 2 - skipped, skippedCount: skipped, scenarioCount: 1 } }
        : { success: true, data: { activeCount: 2, eligibleCount: 2, skippedCount: 0 } },
    }));
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates}
      librarySource={{id:'fixture-template',fingerprint:'a'.repeat(64),audioKind:'legacy',
        scenarios:[{title:'Consulta médica',durationLimitSec:120,scriptPrompt:null}]}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Todos los intérpretes activos' }));
    await screen.findByText(/Vista previa \(solo lectura\): 2 elegibles/);
    fireEvent.click(screen.getByRole('button', { name: 'Asignar plantilla', exact: true }));
    await screen.findByText('Roleplays creados correctamente');
    expect(screen.getByText(new RegExp((2 - skipped) + ' sesiones creadas · ' + skipped + ' omitidas'))).toBeTruthy();
    const notice = screen.queryByRole('region', { name: 'Resultado de asignación con omisiones' });
    expect(Boolean(notice)).toBe(skipped > 0);
    expect(screen.getByLabelText('Enlace al listado administrativo (no es una invitación)')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Consultar sesión creada' })).toBeNull();
    expect(fetchSpy.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
  });

  it('permite consultar una sesión individual confirmada sin repetir la creación', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ok:true,status:200,
      json:async()=>({success:true,data:{sessionId:'synthetic-session-101',inviteLink:'/roleplays/synthetic-session-101'}})});
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates}
      librarySource={{id:'fixture-template',fingerprint:'a'.repeat(64),audioKind:'legacy',
        scenarios:[{title:'Consulta médica',durationLimitSec:120,scriptPrompt:null}]}} />);
    fireEvent.change(screen.getByLabelText(/Destinatario ·/), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Asignar plantilla', exact: true }));
    await screen.findByText('¡Roleplay creado correctamente!');
    expect(screen.getByRole('link', { name: 'Consultar sesión creada' }).getAttribute('href')).toBe('/admin/roleplays/synthetic-session-101');
    expect(screen.getByLabelText('Enlace de invitación del participante')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Resultado de asignación con omisiones' })).toBeNull();
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('busca por identificador, conserva el destinatario al filtrar y no cambia una selección implícitamente', () => {
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} />);
    const search = screen.getByRole('searchbox', { name: 'Buscar intérprete' });
    const selector = screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement;

    fireEvent.change(search, { target: { value: 'int-202' } });
    expect(screen.getByRole('option', { name: /Luis Pérez/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /María García/ })).toBeNull();

    fireEvent.change(selector, { target: { value: '2' } });
    expect(screen.getByText(/Luis Pérez · Intérprete/)).toBeTruthy();

    fireEvent.change(search, { target: { value: 'maria' } });
    // Selected option stays accessible even when it does not match the search.
    expect(screen.getByRole('option', { name: /Luis Pérez/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /María García/ })).toBeTruthy();
    expect(selector.value).toBe('2');
    expect(screen.getByText(/Luis Pérez · Intérprete/)).toBeTruthy();

    fireEvent.change(search, { target: { value: 'sin coincidencias' } });
    expect(selector.value).toBe('2');
    expect(screen.getByText(/Sin coincidencias/)).toBeTruthy();
  });

  it('ofrece selección rápida explícita sin cambiar el destinatario al buscar ni enviar solicitudes', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} />);
    const search = screen.getByRole('searchbox', { name: 'Buscar intérprete' });
    const selector = screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement;
    expect(screen.queryByRole('button', { name: /^Seleccionar a / })).toBeNull();
    fireEvent.change(search, { target: { value: 'maria' } });
    expect(selector.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar a María García' }));
    expect(selector.value).toBe('1');
    expect(screen.getByText('Destinatario seleccionado')).toBeTruthy();
    expect(screen.getByText('INT-101 · Activo')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Seleccionar a María García' })).toBeNull();
    fireEvent.change(search, { target: { value: 'luis' } });
    expect(selector.value).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar a Luis Pérez' }));
    expect(selector.value).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar selección' }));
    expect(selector.value).toBe('');
    expect((search as HTMLInputElement).value).toBe('luis');
    expect(screen.queryByText('Destinatario seleccionado')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('permite elegir explícitamente una coincidencia de candidato con una plantilla reutilizable', () => {
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates}
      librarySource={{id:'fixture-template',fingerprint:'a'.repeat(64),audioKind:'legacy',
        scenarios:[{title:'Consulta médica',durationLimitSec:120,scriptPrompt:null}]}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar candidato' }), { target: { value: 'rosa@ejemplo.test' } });
    const selector = screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement;
    expect(selector.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Seleccionar a Rosa Moreno' }));
    expect(selector.value).toBe('12');
    expect(screen.getByText(/Rosa Moreno · Candidato/)).toBeTruthy();
    expect(screen.getByText('Plantilla seleccionada')).toBeTruthy();
  });

  it.each([
    ['missing', 'APPLIED', 'No se encontró un registro local de cuenta', 'La etapa de Roleplay aún no está confirmada'],
    ['present', 'ROLEPLAY_PENDING', 'Hay un registro local de cuenta', 'La postulación se encuentra en la etapa de Roleplay'],
    ['unknown', null, 'No se pudo comprobar el registro local de cuenta', 'La etapa de Roleplay aún no está confirmada'],
  ] as const)('informa el estado local %s sin convertirlo en una autorización', (localAccountRecord, applicationStatus, accountText, stageText) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={[{ ...candidates[0], localAccountRecord, applicationStatus }]} initialCandidateId={11} />);
    expect(screen.getByText(accountText, { exact: false })).toBeTruthy();
    expect(screen.getByText(stageText, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Revisar reclutamiento' }).getAttribute('href')).toBe('/recruitment');
    expect(fetchSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Intérprete' }));
    expect(screen.queryByText('Comprobación previa del acceso')).toBeNull();
  });

  it('compacta las plantillas extensas y conserva el destinatario al consultar la biblioteca', () => {
    const scenarios = Array.from({length: 7}, (_, index) => ({title:'Intervención ' + (index + 1),durationLimitSec:120,scriptPrompt:null}));
    const href = '/admin/roleplays/library?topic=medical&page=2';
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} libraryReturnHref={href}
      librarySource={{id:'fixture-template',fingerprint:'a'.repeat(64),audioKind:'legacy',scenarios}} />);
    const selector = screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement;
    fireEvent.change(selector,{target:{value:'1'}});
    const more = screen.getByText('Ver 4 escenarios restantes').closest('details')!;
    expect(more.open).toBe(false);
    expect(more.querySelector('ol')?.start).toBe(4);
    expect(more.textContent).toContain('7. Intervención 7');
    expect(screen.getByText('1. Intervención 1').closest('details')).toBeNull();
    expect(screen.getByText('Escenarios de la plantilla:')).toBeTruthy();
    const link = screen.getByRole('link',{name:'Consultar otras plantillas (nueva pestaña)'});
    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    link.addEventListener('click',event=>event.preventDefault(),{once:true});
    fireEvent.click(link);
    expect(selector.value).toBe('1');
    expect(screen.getByText(/María García · Intérprete/)).toBeTruthy();
  });

  it('respeta el candidato precargado y limpia filtros solo cuando se cambia de tipo', () => {
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} initialCandidateId={11} />);
    expect(screen.getByText(/Ana Guzmán · Candidato/)).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar candidato' }), {
      target: { value: 'rosa' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Intérprete' }));
    expect((screen.getByRole('searchbox', { name: 'Buscar intérprete' }) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement).value).toBe('');

    fireEvent.change(screen.getByLabelText(/Destinatario ·/), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Intérprete' }));
    expect((screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement).value).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    expect((screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement).value).toBe('');
  });

  it('muestra la elegibilidad masiva sin crear sesiones ni saltar la verificación del servidor', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { activeCount: 2, eligibleCount: 1, skippedCount: 1 } }),
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} />);
    fireEvent.click(screen.getByRole('button', { name: 'Todos los intérpretes activos' }));

    expect(await screen.findByText(/Vista previa \(solo lectura\): 1 elegibles/)).toBeTruthy();
    expect(screen.getByText(/1 intérprete elegible de 2 activos/)).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/admin/roleplays/eligibility');
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
  });
});
