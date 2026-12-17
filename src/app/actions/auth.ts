'use server';

import { createClient, isSupabaseConfigError } from '@/lib/supabase/server';
import { getSupabaseServiceRoleKey } from '@/lib/supabase/admin';
import { inviteCandidateAuthUser, repairAuthUser } from '@/lib/supabase/auth-users';
import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { createHash } from 'node:crypto';
import { rateLimit } from '@/lib/security/rate-limit';
import type { UserProfile, UserRole } from '@/lib/types';
import { isProtectedAdminEmail, resolveRbacRoleByEmail, resolveUserRoleByEmail } from '@/lib/admin-identity';
import prismaClient from '@/lib/prisma';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { getCurrentActor } from '@/lib/auth/current-actor';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';

const prisma = prismaClient;

const AuthSchema = z.object({
  email: z.string().email().transform(val => val.toLowerCase().trim()),
  password: z.string().min(6),
  role: z.enum(['admin', 'candidate', 'interpreter']).default('interpreter'),
});

function normalizeRbacRole(role: string | null | undefined): UserRole {
  return role?.toLowerCase() === 'admin' ? 'admin' : 'interpreter';
}

// Repair cooldown to prevent infinite loops (5 minutes)
const repairCooldown = new Map<string, number>();
const REPAIR_COOLDOWN_MS = 5 * 60 * 1000;

function canAttemptRepair(email: string): boolean {
  const lastAttempt = repairCooldown.get(email);
  if (!lastAttempt) return true;
  if (Date.now() - lastAttempt > REPAIR_COOLDOWN_MS) {
    repairCooldown.delete(email);
    return true;
  }
  return false;
}

function recordRepairAttempt(email: string) {
  repairCooldown.set(email, Date.now());
}

async function syncUserProfileFromAuth(params: {
  userId: string;
  email: string;
  role: UserRole;
  displayName: string;
}) {
  const resolvedRole = resolveUserRoleByEmail(params.email, params.role);

  const interpreter = resolvedRole === 'admin' || resolvedRole === 'candidate' ? null : await prisma.interpreter.findFirst({
    // Link to an interpreter only by the authoritative corporate email.
    // A matching display name is not proof of identity and can expose another
    // interpreter's profile or production data when names are similar.
    where: { emailCorporativo: params.email },
    select: { id: true },
  });

  await prisma.userProfile.upsert({
    where: { id: params.userId },
    update: {
      email: params.email,
      displayName: params.displayName,
      role: resolvedRole,
      interpreterId: resolvedRole === 'admin' || resolvedRole === 'candidate' ? null : (interpreter?.id ?? null),
    },
    create: {
      id: params.userId,
      email: params.email,
      displayName: params.displayName,
      role: resolvedRole,
      interpreterId: resolvedRole === 'admin' || resolvedRole === 'candidate' ? null : (interpreter?.id ?? null),
    },
  });
}

/**
 * ACTION: User Login
 */
export async function login(formData: FormData) {
  try {
    const emailInput = formData.get('email');
    const passwordInput = formData.get('password');
    const roleInput = formData.get('role');
    // Validate untrusted form fields before any database/provider work.
    const submitted = AuthSchema.parse({
      email: typeof emailInput === 'string' ? emailInput.toLowerCase().trim() : emailInput,
      password: passwordInput,
      role: typeof roleInput === 'string' ? roleInput.toLowerCase() : roleInput ?? undefined,
    });
    const { email, password, role: selectedRole } = submitted;
    // The selected portal is untrusted client input. Supabase users get admin
    // privileges only from the protected identity allowlist or an existing
    // trusted profile; selecting "admin" in the form never elevates a new account.
    const candidateForLogin = await prisma.recruitmentCandidate.findUnique({
      where: { email },
      select: { applications: { select: { status: true }, take: 1, orderBy: { createdAt: 'desc' } } },
    });
    const hasActiveApplication = !!candidateForLogin && candidateForLogin.applications[0]?.status !== 'HIRED';
    const hasHiredApplication = candidateForLogin?.applications[0]?.status === 'HIRED';
    const requestedRole = resolveUserRoleByEmail(email, hasActiveApplication ? 'candidate' : selectedRole);
    const effectiveRequestedRole = resolveUserRoleByEmail(email, hasActiveApplication ? 'candidate' : 'interpreter');
    const validated = AuthSchema.parse({ email, password, role: effectiveRequestedRole });
    const supabase = await createClient();

    const { data, error } = await supabase.auth.signInWithPassword({
      email: validated.email,
      password: validated.password,
    });

    if (error) {
      console.error('[AUTH_LOGIN] External sign-in failed:', safeServerErrorCategory(error));

      // ── LOCAL RBAC FALLBACK ─────────────────────────────────
      // Authenticate against the rbac_users table (works even without
      // Supabase service key).
      console.info('[AUTH_LOGIN] Attempting local RBAC fallback');
      const localUser = await prisma.rbacUser.findUnique({
        where: { email },
        select: { id: true, email: true, name: true, role: true, password: true },
      });

      if (!localUser) {
        console.info('[AUTH_LOGIN] Local RBAC authentication rejected');
        return { success: false, error: 'Credenciales inválidas o error de autenticación.' };
      }

      const passwordMatches = await bcrypt.compare(password, localUser.password);
      if (!passwordMatches) {
        console.info('[AUTH_LOGIN] Local RBAC authentication rejected');
        return { success: false, error: 'Credenciales inválidas o error de autenticación.' };
      }

      const localRole = resolveUserRoleByEmail(email, hasActiveApplication ? 'candidate' : normalizeRbacRole(localUser.role));
      if (normalizeRbacRole(localUser.role) !== localRole) {
        await prisma.rbacUser.update({
          where: { id: localUser.id },
          data: { role: resolveRbacRoleByEmail(email, localUser.role) },
        });
      }
      // The local RBAC database role is authoritative only after its password
      // has been verified. Compare the requested portal to that role, never use
      // the portal selection to calculate or grant the role itself.
      if (requestedRole !== localRole) {
        return {
          success: false,
          error: 'Estas credenciales no corresponden al portal seleccionado.',
        };
      }

      // Try to repair an existing Supabase Auth user (login still works via NextAuth).
      // If the user doesn't exist yet in Supabase Auth, skip provisioning —
      // the client falls through to NextAuth credentials provider instead.
      // This prevents unauthorized account creation from local-only credentials.
      if (getSupabaseServiceRoleKey() && canAttemptRepair(email)) {
        try {
          recordRepairAttempt(email);
          const oldProfile = await prisma.userProfile.findFirst({
            where: { email },
            select: { id: true, interpreterId: true },
          });

          const displayName = localUser.name || email.split('@')[0];
          const repairedUser = await repairAuthUser({
            email,
            password,
            displayName,
          });

          if (repairedUser) {
            const retry = await supabase.auth.signInWithPassword({
              email: validated.email,
              password: validated.password,
            });
            if (!retry.error && retry.data.user) {
              if (oldProfile && oldProfile.id !== retry.data.user.id) {
                // Never delete or duplicate an application profile if an Auth UUID changes unexpectedly.
                console.error('[AUTH_LOGIN] Supabase user ID differs from the existing profile ID; profile preserved for manual reconciliation.');
              } else {
                await syncUserProfileFromAuth({
                  userId: retry.data.user.id,
                  email,
                  role: resolveUserRoleByEmail(email, localRole),
                  displayName,
                });

                const cookieStore = await cookies();
                cookieStore.set('user-role', localRole, { path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 60 * 60 * 24 * 7 });
                return { success: true, role: localRole };
              }
            }
          }
        } catch (fallbackError) {
          console.error('[AUTH_LOGIN] Supabase repair failed:', safeServerErrorCategory(fallbackError));
        }
      }

      // ── NEXT AUTH SESSION ─────────────────────────────────
      const cookieStore = await cookies();
      cookieStore.set('user-role', localRole, { path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 60 * 60 * 24 * 7 });
      return { success: true, role: localRole, nextAuthRequired: true };
    }

    // Fetch minimal profile via Prisma
    const profile = await prisma.userProfile.findUnique({
      where: { id: data.user.id },
      select: { role: true },
    });

    if (!profile) {
      await syncUserProfileFromAuth({
        userId: data.user.id,
        email: validated.email,
        role: resolveUserRoleByEmail(validated.email, effectiveRequestedRole),
        displayName: data.user.user_metadata?.display_name || validated.email.split('@')[0],
      });
    }

    const finalRole = resolveUserRoleByEmail(validated.email, hasActiveApplication ? 'candidate' : hasHiredApplication ? 'interpreter' : (profile?.role ?? effectiveRequestedRole));

    if (profile?.role !== finalRole) {
      await prisma.userProfile.update({
        where: { id: data.user.id },
        data: { role: finalRole, interpreterId: finalRole === 'admin' || finalRole === 'candidate' ? null : undefined },
      });
    }
    const cookieStore3 = await cookies();
    cookieStore3.set('user-role', finalRole, { path: '/', httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 60 * 60 * 24 * 7 });
    return { success: true, role: finalRole };
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return { success: false, error: 'Email o contraseña inválidos.' };
    }

    if (isSupabaseConfigError(err)) {
      console.warn('⚠️ [AUTH_LOGIN] Configuración de Supabase omitida.');
      return {
        success: false,
        error: 'El servicio de autenticación está temporalmente deshabilitado por falta de configuración.',
      };
    }

    console.error('[AUTH_LOGIN] Unexpected error:', safeServerErrorCategory(err));
    return { success: false, error: 'Error interno del sistema.' };
  }
}

/**
 * ACTION: User Registration
 */
export async function register(formData: FormData) {
  const parsed = z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    name: z.string().trim().min(1).max(150),
  }).safeParse({ email: formData.get('email'), name: formData.get('name') });
  if (!parsed.success) return { success: false, error: 'Datos de registro inválidos.' };
  const { email, name } = parsed.data;
  const unavailable = { success: false, error: 'No pudimos preparar el acceso. Intenta más tarde o utiliza la recuperación de cuenta.' };
  const accepted = { success: true };
  // Registration never provisions a protected administrative identity.
  if (isProtectedAdminEmail(email)) return accepted;

  try {
    const requestHeaders = await headers();
    const ip = (requestHeaders.get('x-real-ip')?.trim() ||
      requestHeaders.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown').slice(0, 128);
    const recipientKey = createHash('sha256').update(email).digest('hex');
    if (!rateLimit(ip, { maxRequests: 5, windowMs: 15 * 60_000, keyPrefix: 'registration-ip' }).success ||
        !rateLimit(recipientKey, { maxRequests: 2, windowMs: 15 * 60_000, keyPrefix: 'registration-recipient' }).success) {
      return unavailable;
    }

    const [existingProfile, existingRbacUser, existingCandidate] = await Promise.all([
      prisma.userProfile.findUnique({ where: { email }, select: { id: true } }),
      prisma.rbacUser.findUnique({ where: { email }, select: { id: true } }),
      prisma.recruitmentCandidate.findUnique({
        where: { email },
        select: { applications: { select: { status: true }, take: 1, orderBy: { createdAt: 'desc' } } },
      }),
    ]);
    // Do not expose account existence or reset existing credentials.
    if (existingProfile || existingRbacUser) return accepted;
    if (!getSupabaseServiceRoleKey()) return unavailable;

    const origin = new URL(process.env.NEXT_PUBLIC_SITE_URL || process.env.FRONTEND_ORIGIN ||
      (process.env.NODE_ENV === 'production' ? 'https://interpretes.rd.ibusiness.com.do' : 'http://localhost:3001')).origin;
    if (process.env.NODE_ENV === 'production' && !origin.startsWith('https://')) return unavailable;
    const candidate = !!existingCandidate && existingCandidate.applications[0]?.status !== 'HIRED';
    // Do not accept a password or create a local RBAC credential here.
    // Only the recipient who verifies the emailed invitation may set a password.
    await inviteCandidateAuthUser({
      email, displayName: name, accountType: candidate ? 'candidate' : 'interpreter',
      redirectTo: new URL('/auth/callback?next=/reset-password', origin).toString(),
    });
    return accepted;
  } catch (error) {
    console.warn('[AUTH_REGISTER] Activation request deferred:', safeServerErrorCategory(error));
    return unavailable;
  }
}

/**
 * ACTION: Get Current User Profile (Selective)
 * Uses CurrentActor abstraction — NO auto-provisioning, NO silent repairs.
 * Returns null if profile doesn't exist (caller must handle).
 */
export async function getCurrentProfile(): Promise<UserProfile | null> {
  try {
    const actor = await getCurrentActor();
    if (!actor || !actor.profileId) return null;

    let profile = await prisma.userProfile.findUnique({
      where: { id: actor.profileId },
      select: {
        id: true,
        email: true,
        role: true,
        interpreterId: true,
        displayName: true,
        termsAcceptedAt: true,
        signatureDate: true,
        bankName: true,
        bankAccount: true,
        bankAccountType: true,
        bankCedula: true,
        onboardingComplete: true,
        createdAt: true,
        interpreter: {
          select: {
            id: true,
            externalId: true,
            name: true,
            status: true,
            realtimeStatus: true,
            tariffPerMinute: true,
            emailCorporativo: true,
          },
        },
      },
    });

    if (!profile) return null;

    let resolvedRole = resolveUserRoleByEmail(profile.email, profile.role);
    if (profile.role !== resolvedRole) {
      await prisma.userProfile.update({
        where: { id: profile.id },
        data: { role: resolvedRole, interpreterId: resolvedRole === 'admin' ? null : undefined },
      });
      profile = { ...profile, role: resolvedRole, interpreterId: resolvedRole === 'admin' ? null : profile.interpreterId, interpreter: resolvedRole === 'admin' ? null : profile.interpreter };
    }

    return {
      id: profile.id,
      email: profile.email,
      role: profile.role as UserRole,
      interpreter_id: profile.interpreterId,
      display_name: profile.displayName || '',
      terms_accepted_at: profile.termsAcceptedAt?.toISOString() || null,
      signature_date: profile.signatureDate?.toISOString() || null,
      bank_name: profile.bankName,
      bank_account: profile.bankAccount,
      bank_account_type: profile.bankAccountType,
      bank_cedula: profile.bankCedula,
      onboarding_complete: profile.onboardingComplete || false,
      created_at: profile.createdAt?.toISOString() || new Date().toISOString(),
    };
  } catch (error: unknown) {
    if (isSupabaseConfigError(error)) {
      console.warn('⚠️ [AUTH] Profile fetch omitido por falta de configuración.');
      return null;
    }
    console.error('[AUTH] Profile fetch failed:', safeServerErrorCategory(error));
    return null;
  }
}

export async function logout() {
  // Clear the role cookie
  const cookieStore = await cookies();
  cookieStore.delete('user-role');

  // Sign out of NextAuth if a session exists
  try {
    const { signOut: nextAuthSignOut } = await import('@/lib/auth-rbac');
    await nextAuthSignOut({ redirect: false });
  } catch (_) {
    // Ignore — may not have a NextAuth session
  }

  // Sign out of Supabase
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}

export async function requestPasswordReset(formData: FormData) {
  const parsed = z.string().trim().toLowerCase().email().max(254).safeParse(formData.get('email'));
  if (!parsed.success) return { success: false, error: 'Introduce un correo electrónico válido.' };
  const email = parsed.data;

  try {
    // Use a configured origin only. Do not construct password-recovery URLs
    // from Host / X-Forwarded-Host headers, which can be attacker-controlled.
    const configuredOrigin =
      process.env.NEXT_PUBLIC_SITE_URL ||
      process.env.FRONTEND_ORIGIN ||
      (process.env.NODE_ENV === 'production'
        ? 'https://interpretes.rd.ibusiness.com.do'
        : 'http://localhost:3001');
    const siteOrigin = new URL(configuredOrigin).origin;
    const redirectTo = new URL('/auth/callback?next=/reset-password', siteOrigin).toString();

    // This sends the reset email through Supabase Auth. Never generate a
    // recovery token solely for server logs: action links grant account access.
    const supabase = await createClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo,
    });

    if (error) {
      // Do not log the address or any token. Avoid leaking account existence.
      console.error('[AUTH_RESET] Password reset request failed:', safeServerErrorCategory(error));
      return {
        success: false,
        error: 'No se pudo enviar el enlace de recuperación. Inténtalo más tarde.',
      };
    }

    return { success: true };
  } catch (err: unknown) {
    if (isSupabaseConfigError(err)) {
      return { success: false, error: 'Servicio deshabilitado temporalmente.' };
    }
    console.error(
      '[AUTH_RESET] Unexpected recovery error:',
      safeServerErrorCategory(err)
    );
    return {
      success: false,
      error: 'No se pudo enviar el enlace de recuperación. Inténtalo más tarde.',
    };
  }
}

export async function updatePassword(formData: FormData) {
  const password = formData.get('password');
  const confirmPassword = formData.get('confirmPassword');

  if (typeof password !== 'string' || !password || password !== confirmPassword) {
    return { success: false, error: 'Las contraseñas no coinciden o están vacías.' };
  }
  // Match the candidate portal minimum and prevent bcrypt truncation in
  // the existing legacy password synchronization path.
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return { success: false, error: 'Utiliza al menos 8 caracteres y no más de 72 bytes en tu contraseña.' };
  }

  const invalidSession = {
    success: false,
    error: 'Tu sesión de activación o recuperación no está disponible. Solicita un nuevo enlace o inicia sesión nuevamente.',
  };

  try {
    const supabase = await createClient();
    const { data: current, error: currentError } = await supabase.auth.getUser();
    const user = current?.user;
    const email = user?.email?.trim().toLowerCase();
    const confirmedAt = Date.parse(user?.email_confirmed_at ?? '');
    if (currentError || !user?.id || !email || user.is_anonymous ||
        !Number.isFinite(confirmedAt) || confirmedAt > Date.now()) {
      return invalidSession;
    }

    const { data, error } = await supabase.auth.updateUser({ password });
    if (error) {
      console.warn('[AUTH_UPDATE_PASSWORD] Provider rejected update:', safeServerErrorCategory(error));
      return { success: false, error: 'No pudimos actualizar la contraseña. Verifica tu sesión o solicita un nuevo enlace.' };
    }

    // Only the authenticated account may drive the existing local credential sync.
    if (data.user?.id !== user.id || data.user?.email?.trim().toLowerCase() !== email) {
      console.warn('[AUTH_UPDATE_PASSWORD] Updated identity could not be confirmed');
      return { success: false, error: 'No pudimos confirmar la actualización. Inicia sesión nuevamente antes de repetirla.' };
    }

    try {
      const existing = await prisma.rbacUser.findUnique({ where: { email }, select: { id: true } });
      if (existing) {
        const hashedPassword = await bcrypt.hash(password, 10);
        await prisma.rbacUser.updateMany({
          where: { id: existing.id, email },
          data: { password: hashedPassword },
        });
      }
    } catch (rbacSyncErr) {
      console.warn('[AUTH_UPDATE_PASSWORD] Local RBAC sync skipped:', safeServerErrorCategory(rbacSyncErr));
    }

    return { success: true };
  } catch (err: unknown) {
    if (isSupabaseConfigError(err)) {
      return { success: false, error: 'Servicio deshabilitado temporalmente.' };
    }
    console.warn('[AUTH_UPDATE_PASSWORD] Unexpected update error:', safeServerErrorCategory(err));
    return { success: false, error: 'Error al actualizar la contraseña.' };
  }
}
