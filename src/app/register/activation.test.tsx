// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
const m = vi.hoisted(() => ({ register: vi.fn() }));
vi.mock('@/app/actions/auth', () => ({ register: m.register }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@/components/ThemeSwitcher', () => ({ ThemeSwitcher: () => null }));
import RegisterPage from './page';
afterEach(() => cleanup());
describe('registration activation', () => {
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
