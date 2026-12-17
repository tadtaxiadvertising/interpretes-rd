// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
const m = vi.hoisted(() => ({ register: vi.fn() }));
vi.mock('@/app/actions/auth', () => ({ register: m.register }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@/components/ThemeSwitcher', () => ({ ThemeSwitcher: () => null }));
import RegisterPage from './page';
afterEach(() => { cleanup(); vi.resetAllMocks(); });
describe('registration activation', () => {
  it('prevents overlapping activation requests and preserves the form after failure', async () => {
    let complete!: (value: { success: boolean; error?: string }) => void;
    m.register.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    m.register.mockResolvedValueOnce({ success: true });
    render(<RegisterPage />);
    const name = screen.getByLabelText('Nombre completo') as HTMLInputElement;
    const email = screen.getByLabelText('Correo electrónico') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Test Candidate' } });
    fireEvent.change(email, { target: { value: 'candidate@example.test' } });
    expect(email.form).not.toBeNull();
    fireEvent.submit(email.form!);
    fireEvent.submit(email.form!);
    expect(m.register).toHaveBeenCalledTimes(1);
    complete({ success: false, error: 'Intenta más tarde.' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Intenta más tarde.'));
    expect(name.value).toBe('Test Candidate');
    expect(email.value).toBe('candidate@example.test');
    fireEvent.submit(email.form!);
    expect(await screen.findByRole('heading', { name: 'Revisa tu correo' })).toBeTruthy();
    expect(m.register).toHaveBeenCalledTimes(2);
  });

  it('matches the server input limits and supports browser autofill', () => {
    render(<RegisterPage />);
    const name = screen.getByLabelText('Nombre completo') as HTMLInputElement;
    const email = screen.getByLabelText('Correo electrónico') as HTMLInputElement;
    expect(name.maxLength).toBe(150);
    expect(name.autocomplete).toBe('name');
    expect(email.maxLength).toBe(254);
    expect(email.autocomplete).toBe('email');
  });

  it('asks for mailbox activation before any password is entered', async () => {
    m.register.mockResolvedValueOnce({ success: true });
    render(<RegisterPage />);
    expect(screen.queryByLabelText('Contraseña')).toBeNull();
    fireEvent.change(screen.getByLabelText('Nombre completo'), { target: { value: 'Test Candidate' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'candidate@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar activación' }));
    expect(await screen.findByRole('heading', { name: 'Revisa tu correo' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Recuperar o activar mi acceso' }).getAttribute('href')).toBe('/forgot-password');
    expect(m.register.mock.calls[0][0].has('password')).toBe(false);
  });
});
