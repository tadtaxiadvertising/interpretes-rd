// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import TranscriptionStatus from './transcription-status';
import { getTranscriptionAdminStatus } from '@/lib/transcription/admin-status';

afterEach(cleanup);

describe('Groq configuration panel',()=>{
  it('shows disabled state and missing budgets without suggesting activation',()=>{
    render(<TranscriptionStatus status={getTranscriptionAdminStatus({})}/>);
    expect(screen.getByRole('heading',{name:'Groq · Proveedores de IA'})).toBeTruthy();
    expect(screen.getByText(/Clave API presente: Pendiente/)).toBeTruthy();
    expect(screen.getAllByText('Sin configurar')).toHaveLength(4);
    expect(screen.queryByRole('button',{name:/activar/i})).toBeNull();
  });
  it('does not render the raw credential',()=>{
    render(<TranscriptionStatus status={getTranscriptionAdminStatus({GROQ_API_KEY:'secret-fixture'})}/>);
    expect(screen.queryByText(/secret-fixture/)).toBeNull();
    expect(screen.getByText(/Clave API presente: Listo/)).toBeTruthy();
  });
});
