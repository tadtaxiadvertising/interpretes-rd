// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewRoleplayForm from './NewRoleplayForm';

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch, ...props }: { href: string; children: ReactNode; className?: string; target?: string; rel?: string; prefetch?: boolean }) =>
    <a href={href} data-prefetch={prefetch === false ? 'false' : undefined} {...props}>{children}</a>,
}));

const interpreters = [{ id: 1, name: 'Intérprete sintético', status: 'Activo' }];
const candidates = [
  { id: 11, name: 'Ana Guzmán', email: 'ana@ejemplo.test' },
  { id: 12, name: 'Rosa Moreno', email: 'rosa@ejemplo.test' },
];
const librarySource = {
  id: 'synthetic-template',
  fingerprint: 'a'.repeat(64),
  scenarios: [{ title: 'Intervención sintética', durationLimitSec: 120, scriptPrompt: '' }],
};

const KNOWN_STATUSES = [
  'DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS',
  'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED',
] as const;

function renderForm() {
  render(<NewRoleplayForm interpreters={interpreters} candidates={candidates} librarySource={librarySource} />);
}

function selectParticipant(id: string) {
  fireEvent.change(screen.getByLabelText(/Destinatario ·/), { target: { value: id } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Asignar plantilla' }));
}

function conflictResponse(sessionId: unknown, status: unknown) {
  return {
    ok: false,
    status: 409,
    json: async () => ({
      success: false,
      error: `Participant already has a roleplay session in status ${String(status)}`,
      sessionId,
      status,
    }),
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Roleplay admin: conflicto HTTP 409 individual de candidato', () => {
  it.each(KNOWN_STATUSES)('muestra el enlace a la sesión existente para el estado %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('candidato-session_1', status);
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();

    const link = await screen.findByRole('link', { name: /Consultar la sesión existente/ });
    expect(link.getAttribute('href')).toBe('/admin/roleplays/candidato-session_1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('data-prefetch')).toBe('false');
    expect(screen.getByRole('alert').textContent).toContain(`estado ${status}`);
    expect(screen.queryByText('¡Roleplay creado correctamente!')).toBeNull();
  });

  it('no muestra enlace si el ID de sesión no es válido', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('bad id!', 'INVITED');
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();

    await screen.findByText(/Participant already has a roleplay session/);
    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
  });

  it('no muestra enlace si el estado no está reconocido', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('candidato-session_1', 'ESTADO_UNKNOWN');
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();

    await screen.findByText(/Participant already has a roleplay session/);
    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
  });

  it('no muestra enlace para un conflicto de intérprete aunque el payload sea válido', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('interpreter-session_1', 'EVALUATED');
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    selectParticipant('1');
    submit();

    await screen.findByText(/Participant already has a roleplay session/);
    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
  });

  it('oculta el enlace y el error al cambiar de candidato', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('candidato-session_11', 'INVITED');
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();
    await screen.findByRole('link', { name: /Consultar la sesión existente/ });

    selectParticipant('12');

    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText(/Destinatario ·/) as HTMLSelectElement).value).toBe('12');
  });

  it('oculta el enlace al cambiar el tipo de destinatario', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/admin/roleplays') return conflictResponse('candidato-session_11', 'INVITED');
      throw new Error(`Solicitud inesperada: ${String(input)}`);
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();
    await screen.findByRole('link', { name: /Consultar la sesión existente/ });

    fireEvent.click(screen.getByRole('button', { name: 'Intérprete' }));
    selectParticipant('1');

    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('permite reintentar y limpia el enlace al iniciar una nueva creación', async () => {
    let createCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== '/api/admin/roleplays') throw new Error(`Solicitud inesperada: ${String(input)}`);
      createCalls += 1;
      if (createCalls === 1) return conflictResponse('candidato-session_11', 'INVITED');
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { inviteLink: '/roleplays/nueva-sesion', sessionId: 'nueva-sesion' } }),
      };
    }));

    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Candidato' }));
    selectParticipant('11');
    submit();
    await screen.findByRole('link', { name: /Consultar la sesión existente/ });

    submit();

    await waitFor(() => expect(screen.getByText('¡Roleplay creado correctamente!')).toBeTruthy());
    expect(createCalls).toBe(2);
    expect(screen.queryByRole('link', { name: /Consultar la sesión existente/ })).toBeNull();
  });
});