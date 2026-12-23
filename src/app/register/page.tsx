'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Mail, AlertCircle, Loader2, User } from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';
import { ThemeSwitcher } from '@/components/ThemeSwitcher';
import { register } from '@/app/actions/auth';
import { safeNextPath } from '@/lib/auth/safe-next';

export default function RegisterPage() {
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [nextPath, setNextPath] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setNextPath(safeNextPath(params.get('next')));
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setIsLoading(true);
    setError(null);

    try {
      const formData = new FormData(e.currentTarget);
      const result = await register(formData);

      if (result?.success) {
        setRequested(true);
      } else {
        setError(result && 'error' in result && result.error ? result.error : 'No pudimos preparar tu acceso.');
      }
    } catch {
      setError('No pudimos preparar tu acceso. Inténtalo de nuevo.');
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  };

  return (
    <div className="theme-login min-h-screen flex items-center justify-center bg-[#0a0a0f] relative overflow-hidden">
      <div className="absolute inset-0">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl animate-pulse" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-red-600/10 rounded-full blur-3xl animate-pulse delay-1000" />
      </div>

      <div className="relative z-10 w-full max-w-md px-6">
        <div className="mb-4 flex justify-end"><ThemeSwitcher /></div>
        <div className="text-center mb-10">
          <Image src="/interpretes-rd-logo.webp" alt="Logo Intérpretes RD" width={92} height={92} className="mx-auto mb-4 rounded-2xl bg-white p-2 shadow-sm" />
          <h1 className="brand-heading text-3xl font-bold">
            Intérpretes RD
          </h1>
          <p className="text-gray-500 text-sm mt-2 uppercase tracking-widest">Crear acceso seguro</p>
          <p className="mx-auto mt-3 max-w-sm text-sm leading-6 text-gray-400">
            Utiliza el correo de tu postulación. Primero verifica el enlace recibido por correo y después establece tu contraseña.
          </p>
        </div>

        <div className="glass rounded-3xl p-8 border border-white/10">
          {error && (
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-red-500/10 border border-red-500/20 mb-6">
              <AlertCircle size={18} className="text-red-400 shrink-0" />
              <div className="space-y-2"><p role="alert" className="text-sm text-red-300">{error}</p><Link href="/forgot-password" className="inline-block text-sm font-semibold text-blue-300 underline underline-offset-2">Recuperar o activar mi acceso</Link></div>
            </div>
          )}

          {requested ? (
            <div role="status" className="space-y-4 text-center">
              <h2 className="text-xl font-bold text-white">Revisa tu correo</h2>
              <p className="text-sm text-gray-400">Si corresponde crear una cuenta, recibirás un enlace de activación. Si ya tienes acceso, inicia sesión o solicita una recuperación. No necesitas volver a postularte.</p>
              <Link href="/forgot-password" className="inline-block text-sm font-semibold text-blue-400 underline">Recuperar o activar mi acceso</Link>
            </div>
          ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="name" className="block text-sm font-medium text-gray-400 mb-2">
                Nombre completo
              </label>
              <div className="relative">
                <User size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  id="name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  maxLength={150}
                  required
                  placeholder="Tu nombre y apellido"
                  className="w-full pl-12 pr-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 transition-all"
                />
              </div>
            </div>

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-400 mb-2">
                Correo electrónico
              </label>
              <div className="relative">
                <Mail size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500" />
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  required
                  placeholder="usuario@interpretesrd.com"
                  className="w-full pl-12 pr-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 transition-all"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className={`w-full py-3 text-white font-semibold rounded-xl transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400`}
            >
              {isLoading ? (
                <>
                  <Loader2 size={18} className="animate-spin" />
                  Solicitando acceso...
                </>
              ) : (
                'Solicitar activación'
              )}
            </button>
          </form>
          )}

          <div className="mt-6 text-center">
            <p className="text-gray-500 text-sm">
              ¿Ya tienes una cuenta?{' '}
              <Link href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"} className="text-blue-400 hover:text-blue-300 font-medium">
                Iniciar sesión
              </Link>
            </p>
          </div>
        </div>

        <p className="text-center text-gray-600 text-xs mt-8">
          © 2026 Intérpretes RD. Acceso seguro a tu cuenta.
        </p>
      </div>
    </div>
  );
}
