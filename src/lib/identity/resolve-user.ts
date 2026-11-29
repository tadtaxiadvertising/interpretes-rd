import { createClient } from '@/lib/supabase/server';
import prisma from '@/lib/prisma';
import { cache } from 'react';
import { candidateAssignmentScope, interpreterAssignmentScope } from '@/lib/roleplay-assignment-ownership';
import { UserRole } from '@/lib/types';
import { auth } from '@/lib/auth-rbac';
import { hasAuthoritativeAuthJsRole, resolveUserRoleByEmail } from '@/lib/admin-identity';

export type AuthProvider = 'supabase' | 'authjs';

export type OnboardingStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'NEEDS_REVIEW';

export type RoleplayState = 
  | 'NO_ROLEPLAY' 
  | 'DRAFT'
  | 'INVITED' 
  | 'STARTED' 
  | 'IN_PROGRESS' 
  | 'SUBMITTED' 
  | 'UNDER_REVIEW' 
  | 'EVALUATED' 
  | 'PASSED' 
  | 'FAILED' 
  | 'EXPIRED' 
  | 'CANCELLED';

export type ResolvedIdentity = {
  userId: string;
  profileId: string | null;
  interpreterId: number | null;
  candidateId: number | null;
  candidateHired: boolean;
  email: string | null;
  role: UserRole;
  provider: AuthProvider;
  onboardingStatus: OnboardingStatus;
  onboardingStep: 'legal' | 'banking' | 'tutorial' | 'complete' | null;
  onboardingVersion: number;
  onboardingCompletedAt: Date | null;
  roleplayState: RoleplayState;
  roleplaySessionId: string | null;
  eligibility: {
    canAccessDashboard: boolean;
    canStartRoleplay: boolean;
    needsOnboarding: boolean;
    needsRoleplay: boolean;
  };
};

function normalizeRbacRole(role: string | null | undefined): UserRole {
  return role?.toLowerCase() === 'admin' ? 'admin' : 'interpreter';
}

export function computeOnboardingStatus(profile: {
  onboardingComplete: boolean;
  termsAcceptedAt: Date | null;
  bankName: string | null;
  bankAccount: string | null;
  bankCedula: string | null;
  bankAccountType: string | null;
  signatureDate: Date | null;
}, interpreter: {
  documentosCompleto: boolean | null;
  banco: string | null;
  cuentaPago: string | null;
  tipoCuenta: string | null;
  cedulaRnc: string | null;
  notas: string | null;
} | null, isAuthJsUser: boolean): {
  status: OnboardingStatus;
  step: 'legal' | 'banking' | 'tutorial' | 'complete' | null;
  version: number;
  completedAt: Date | null;
} {
  // For Auth.js users, onboarding state lives on Interpreter
  if (isAuthJsUser && interpreter) {
    const hasTerms = !!interpreter.documentosCompleto || interpreter.notas?.includes('[TERMS_ACCEPTED]');
    const hasBanking = !!(interpreter.banco && interpreter.cuentaPago && interpreter.tipoCuenta && interpreter.cedulaRnc);
    
    if (interpreter.documentosCompleto) {
      // Legacy completion flags are not proof that required banking data still
      // exists. Never fabricate a completion timestamp when no canonical date
      // is persisted for Auth.js identities.
      if (!hasBanking) {
        return { status: 'NEEDS_REVIEW', step: 'banking', version: 1, completedAt: null };
      }
      return { status: 'COMPLETED', step: 'complete', version: 1, completedAt: null };
    }
    if (hasTerms && hasBanking) {
      return { status: 'IN_PROGRESS', step: 'tutorial', version: 1, completedAt: null };
    }
    if (hasTerms) {
      return { status: 'IN_PROGRESS', step: 'banking', version: 1, completedAt: null };
    }
    return { status: 'NOT_STARTED', step: 'legal', version: 1, completedAt: null };
  }

  // For Supabase users, onboarding state lives on UserProfile
  const hasTerms = !!profile.termsAcceptedAt;
  const hasBanking = !!(profile.bankName && profile.bankAccount && profile.bankAccountType && profile.bankCedula);
  
  if (profile.onboardingComplete) {
    // Check for NEEDS_REVIEW - completed flag but missing data
    if (!hasTerms || !hasBanking) {
      return { status: 'NEEDS_REVIEW', step: hasTerms ? 'banking' : 'legal', version: 1, completedAt: null };
    }
    return { status: 'COMPLETED', step: 'complete', version: 1, completedAt: profile.signatureDate };
  }
  
  if (hasTerms && hasBanking) {
    return { status: 'IN_PROGRESS', step: 'tutorial', version: 1, completedAt: null };
  }
  if (hasTerms) {
    return { status: 'IN_PROGRESS', step: 'banking', version: 1, completedAt: null };
  }
  return { status: 'NOT_STARTED', step: 'legal', version: 1, completedAt: null };
}

export function computeRoleplayState(session: {
  id: string;
  status: string;
  interpreterId: number | null;
  recruitmentCandidateId: number | null;
  currentScenarioIndex: number;
  recordedAudioUrl: string | null;
  submittedAt: Date | null;
  evaluatedAt: Date | null;
  qaScoreId: number | null;
  access: { usedAt: Date | null; expiresAt: Date; validatedAt: Date | null; startedAt: Date | null } | null;
} | null, targetInterpreterId: number | null, targetCandidateId: number | null): {
  state: RoleplayState;
  sessionId: string | null;
} {
  if (!session) {
    return { state: 'NO_ROLEPLAY', sessionId: null };
  }

  // Map the persisted RoleplayStatus to the derived routing state. The
  // vocabulary here MUST match the RoleplayStatus enum and the transitions
  // written by the roleplay service (DRAFT/INVITED/STARTED/IN_PROGRESS/
  // SUBMITTED/UNDER_REVIEW/EVALUATED/PASSED/FAILED/EXPIRED/CANCELLED).
  switch (session.status) {
    case 'DRAFT':
    case 'INVITED':
      return { state: 'INVITED', sessionId: session.id };
    case 'STARTED':
      return { state: 'STARTED', sessionId: session.id };
    case 'IN_PROGRESS':
      return { state: 'IN_PROGRESS', sessionId: session.id };
    case 'SUBMITTED':
      return { state: 'SUBMITTED', sessionId: session.id };
    case 'UNDER_REVIEW':
      return { state: 'UNDER_REVIEW', sessionId: session.id };
    case 'EVALUATED':
      return { state: 'EVALUATED', sessionId: session.id };
    case 'PASSED':
      return { state: 'PASSED', sessionId: session.id };
    case 'FAILED':
      return { state: 'FAILED', sessionId: session.id };
    case 'EXPIRED':
      return { state: 'EXPIRED', sessionId: session.id };
    case 'CANCELLED':
      return { state: 'CANCELLED', sessionId: session.id };
    default:
      // Fail-fast on unknown status: persisted data must use canonical RoleplayStatus enum.
      // Legacy 'PENDING' was removed in v3.6.0; any unknown value indicates data corruption
      // or a missing migration that must be fixed upstream.
      throw new Error(`Unknown RoleplayStatus: ${session.status}`);
  }
}

export function computeEligibility(
  onboardingStatus: OnboardingStatus,
  roleplayState: RoleplayState,
  role: UserRole
): ResolvedIdentity['eligibility'] {
  if (role === 'admin') {
    return {
      canAccessDashboard: true,
      canStartRoleplay: false,
      needsOnboarding: false,
      needsRoleplay: false,
    };
  }

  if (role === 'candidate') {
    const activeRoleplay = roleplayState === 'INVITED' || roleplayState === 'STARTED' || roleplayState === 'IN_PROGRESS';
    return { canAccessDashboard: false, canStartRoleplay: activeRoleplay || roleplayState === 'NO_ROLEPLAY', needsOnboarding: false, needsRoleplay: roleplayState === 'INVITED' || roleplayState === 'NO_ROLEPLAY' };
  }

  const needsOnboarding = onboardingStatus !== 'COMPLETED';
  const needsRoleplay = !needsOnboarding && roleplayState === 'INVITED';
  const canStartRoleplay = !needsOnboarding && (roleplayState === 'INVITED' || roleplayState === 'STARTED' || roleplayState === 'IN_PROGRESS');
  const canAccessDashboard = !needsOnboarding && roleplayState !== 'INVITED' && roleplayState !== 'STARTED' && roleplayState !== 'IN_PROGRESS';

  return {
    canAccessDashboard,
    canStartRoleplay,
    needsOnboarding,
    needsRoleplay,
  };
}

async function resolveActorFromSupabase(
  supabaseUser: { id: string; email?: string | null; user_metadata?: { display_name?: string } }
): Promise<ResolvedIdentity | null> {
  const userId = supabaseUser.id;
  const email = supabaseUser.email?.toLowerCase().trim() || null;

  if (!email) return null;

  // Fetch profile
  const profile = await prisma.userProfile.findUnique({
    where: { id: userId },
    include: {
      interpreter: {
        select: {
          id: true,
          documentosCompleto: true,
          banco: true,
          cuentaPago: true,
          tipoCuenta: true,
          cedulaRnc: true,
          notas: true,
        }
      }
    }
  });

  let resolvedRole: UserRole = 'interpreter';
  let interpreterId: number | null = profile?.interpreterId ?? null;
  let candidateId: number | null = null;

  if (profile) {
    resolvedRole = resolveUserRoleByEmail(profile.email, profile.role);
    interpreterId = resolvedRole === 'admin' ? null : (profile.interpreterId ?? null);
  } else {
    resolvedRole = resolveUserRoleByEmail(email, 'interpreter');
  }

  // If no interpreterId linked, try to find by email (migration/repair fallback — TEMPORARY).
  // This fallback exists only for legacy profiles missing the interpreterId link.
  // Once all user_profiles have interpreterId populated, this block MUST be removed.
  // DO NOT use email as permanent identity — see AGENTS.md Identity invariant.
  if (resolvedRole !== 'admin' && !interpreterId) {
    // Resolve ownership only by the authoritative corporate email.
    // Display names may be duplicated or user-editable and are not identity proof.
    const interpreter = await prisma.interpreter.findFirst({
      where: { emailCorporativo: email },
      select: { id: true },
    });
    interpreterId = interpreter?.id ?? null;
  }

  // Resolve candidate identity by email (candidate becomes future interpreter).
  // Candidate data is authoritative for recruitment/roleplay continuation.
  let candidateHired = false;
  if (resolvedRole !== 'admin' && email) {
    const candidate = await prisma.recruitmentCandidate.findUnique({
      where: { email },
      select: {
        id: true,
        applications: { select: { status: true, hiredInterpreterId: true }, take: 1, orderBy: { createdAt: 'desc' } },
      },
    });
    if (candidate) {
      candidateId = candidate.id;
      const app = candidate.applications[0];
      candidateHired = app?.status === 'HIRED';
      if (candidateHired) {
        if (resolvedRole === 'candidate') resolvedRole = 'interpreter';
        if (!interpreterId && app?.hiredInterpreterId) interpreterId = app.hiredInterpreterId;
      } else {
        resolvedRole = 'candidate';
        interpreterId = null;
      }
    }
  }

  // Route only to sessions owned by the effective role. Legacy dual-linked
  // recruitment rows must not become operational interpreter assignments.
  let roleplaySession: any = null;
  if (resolvedRole === 'interpreter' && interpreterId) {
    roleplaySession = await prisma.roleplaySession.findFirst({
      where: { 
        ...interpreterAssignmentScope(interpreterId),
        status: { in: ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED'] } 
      },
      include: { access: true },
      orderBy: { createdAt: 'desc' },
    });
  }
  if (resolvedRole === 'candidate' && candidateId) {
    roleplaySession = await prisma.roleplaySession.findFirst({
      where: { 
        ...candidateAssignmentScope(candidateId),
        status: { in: ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED'] } 
      },
      include: { access: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  const isAuthJsUser = false; // Supabase user
  const onboarding = resolvedRole === 'candidate'
    ? { status: 'COMPLETED' as const, step: 'complete' as const, version: 1, completedAt: null }
    : computeOnboardingStatus(
    { 
      onboardingComplete: profile?.onboardingComplete ?? false,
      termsAcceptedAt: profile?.termsAcceptedAt ?? null,
      bankName: profile?.bankName ?? null,
      bankAccount: profile?.bankAccount ?? null,
      bankCedula: profile?.bankCedula ?? null,
      bankAccountType: profile?.bankAccountType ?? null,
      signatureDate: profile?.signatureDate ?? null,
    },
    profile?.interpreter ?? null,
    isAuthJsUser
  );

  const roleplay = computeRoleplayState(roleplaySession, interpreterId, candidateId);
  const eligibility = computeEligibility(onboarding.status, roleplay.state, resolvedRole);

  return {
    userId,
    profileId: profile?.id ?? null,
    interpreterId,
    candidateId,
    candidateHired,
    email,
    role: resolvedRole,
    provider: 'supabase',
    onboardingStatus: onboarding.status,
    onboardingStep: onboarding.step,
    onboardingVersion: onboarding.version,
    onboardingCompletedAt: onboarding.completedAt,
    roleplayState: roleplay.state,
    roleplaySessionId: roleplay.sessionId,
    eligibility,
  };
}

async function resolveActorFromAuthJs(): Promise<ResolvedIdentity | null> {
  try {
    const session = await auth();
    if (!session?.user?.id) return null;
    const authoritativeRole = (session.user as { role?: unknown }).role;
    if (!hasAuthoritativeAuthJsRole(authoritativeRole)) return null;

    const userId = session.user.id;
    const email = session.user.email?.toLowerCase().trim() || null;
    let role = normalizeRbacRole(authoritativeRole);
    const interpreterId = (session.user as any).interpreterId ?? null;

    if (!email) return null;

    let candidateId: number | null = null;
    let profileId: string | null = null;

    // For Auth.js users, try to find linked profile
    const profile = await prisma.userProfile.findUnique({
      where: { email },
      include: {
        interpreter: {
          select: {
            id: true,
            documentosCompleto: true,
            banco: true,
            cuentaPago: true,
            tipoCuenta: true,
            cedulaRnc: true,
            notas: true,
          }
        }
      }
    });
    profileId = profile?.id ?? null;

    // If no interpreterId in session, try to find by email
    let resolvedInterpreterId = interpreterId ?? profile?.interpreterId ?? null;
    if (role !== 'admin' && !resolvedInterpreterId) {
      const interpreter = await prisma.interpreter.findFirst({
        where: { emailCorporativo: email },
        select: { id: true },
      });
      resolvedInterpreterId = interpreter?.id ?? null;
    }

    // Resolve candidate identity by email (candidate becomes future interpreter).
    let candidateHired = false;
    if (role !== 'admin' && email) {
      const candidate = await prisma.recruitmentCandidate.findUnique({
        where: { email },
        select: {
          id: true,
          applications: { select: { status: true, hiredInterpreterId: true }, take: 1, orderBy: { createdAt: 'desc' } },
        },
      });
      if (candidate) {
        candidateId = candidate.id;
        const app = candidate.applications[0];
        candidateHired = app?.status === 'HIRED';
        if (candidateHired) {
          if (role === 'candidate') role = 'interpreter';
          if (!resolvedInterpreterId && app?.hiredInterpreterId) resolvedInterpreterId = app.hiredInterpreterId;
        } else {
          role = 'candidate';
          resolvedInterpreterId = null;
        }
      }
    }

    // Route only to sessions owned by the effective role. Legacy dual-linked
    // recruitment rows must not become operational interpreter assignments.
    let roleplaySession: any = null;
    if (role === 'interpreter' && resolvedInterpreterId) {
      roleplaySession = await prisma.roleplaySession.findFirst({
        where: { 
          ...interpreterAssignmentScope(resolvedInterpreterId),
          status: { in: ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED'] } 
        },
        include: { access: true },
        orderBy: { createdAt: 'desc' },
      });
    }
    if (role === 'candidate' && candidateId) {
      roleplaySession = await prisma.roleplaySession.findFirst({
        where: { 
          ...candidateAssignmentScope(candidateId),
          status: { in: ['DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED'] } 
        },
        include: { access: true },
        orderBy: { createdAt: 'desc' },
      });
    }

    const isAuthJsUser = true;
    // Resolve linked Interpreter even when UserProfile.interpreter is absent.
    const onboardingInterpreter = resolvedInterpreterId
      ? (profile?.interpreter && profile.interpreter.id === resolvedInterpreterId
        ? profile.interpreter
        : await prisma.interpreter.findUnique({
            where: { id: resolvedInterpreterId },
            select: {
              id: true,
              documentosCompleto: true,
              banco: true,
              cuentaPago: true,
              tipoCuenta: true,
              cedulaRnc: true,
              notas: true,
            },
          }))
      : profile?.interpreter ?? null;
    const onboarding = role === 'candidate'
      ? { status: 'COMPLETED' as const, step: 'complete' as const, version: 1, completedAt: null }
      : computeOnboardingStatus(
      { 
        onboardingComplete: profile?.onboardingComplete ?? false,
        termsAcceptedAt: profile?.termsAcceptedAt ?? null,
        bankName: profile?.bankName ?? null,
        bankAccount: profile?.bankAccount ?? null,
        bankCedula: profile?.bankCedula ?? null,
        bankAccountType: profile?.bankAccountType ?? null,
        signatureDate: profile?.signatureDate ?? null,
      },
      onboardingInterpreter,
      isAuthJsUser
    );

    const roleplay = computeRoleplayState(roleplaySession, resolvedInterpreterId, candidateId);
    const eligibility = computeEligibility(onboarding.status, roleplay.state, role);

    return {
      userId,
      profileId,
      interpreterId: resolvedInterpreterId,
      candidateId,
      candidateHired,
      email,
      role,
      provider: 'authjs',
      onboardingStatus: onboarding.status,
      onboardingStep: onboarding.step,
      onboardingVersion: onboarding.version,
      onboardingCompletedAt: onboarding.completedAt,
      roleplayState: roleplay.state,
      roleplaySessionId: roleplay.sessionId,
      eligibility,
    };
  } catch {
    return null;
  }
}

export const resolveCurrentIdentity = cache(async (): Promise<ResolvedIdentity | null> => {
  // Try Supabase first
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const identity = await resolveActorFromSupabase(user);
      if (identity) return identity;
    }
  } catch {
    // Supabase not configured or error, fall through to Auth.js
  }

  // Fallback to Auth.js
  return await resolveActorFromAuthJs();
});

export function requireIdentity(identity: ResolvedIdentity | null): ResolvedIdentity {
  if (!identity) {
    throw new Error('Not authenticated');
  }
  return identity;
}

export function requireRole(identity: ResolvedIdentity | null, requiredRoles: UserRole[]): ResolvedIdentity {
  const i = requireIdentity(identity);
  if (!requiredRoles.includes(i.role)) {
    throw new Error('Access denied: insufficient permissions');
  }
  return i;
}

export function requireOwnership(
  identity: ResolvedIdentity | null,
  resourceInterpreterId: number | null
): ResolvedIdentity {
  const i = requireIdentity(identity);
  // A missing owner is not proof of ownership (null === null). Keep this
  // guard aligned with src/lib/auth/current-actor.ts:requireOwnership.
  if (i.role === 'admin') return i;
  if (
    i.role !== 'interpreter' ||
    !Number.isSafeInteger(i.interpreterId) ||
    i.interpreterId === null ||
    i.interpreterId <= 0 ||
    !Number.isSafeInteger(resourceInterpreterId) ||
    resourceInterpreterId === null ||
    resourceInterpreterId <= 0 ||
    i.interpreterId !== resourceInterpreterId
  ) {
    throw new Error('Access denied: not your resource');
  }
  return i;
}

export function resolveOnboardingState(identity: ResolvedIdentity): {
  status: OnboardingStatus;
  step: 'legal' | 'banking' | 'tutorial' | 'complete' | null;
  version: number;
  completedAt: Date | null;
} {
  // Use the onboardingStatus directly from the resolved identity,
  // as it was computed by resolveActorFromSupabase or resolveActorFromAuthJs
  const status = identity.onboardingStatus as OnboardingStatus;
  const step = identity.onboardingStep as 'legal' | 'banking' | 'tutorial' | 'complete' | null;
  const version = identity.onboardingVersion;
  const completedAt = identity.onboardingCompletedAt;
  return { status, step, version, completedAt };
}

export function resolveDestination(identity: ResolvedIdentity): string {
  // Admin always goes to admin panel
  if (identity.role === 'admin') {
    return '/admin';
  }

  if (identity.role === 'candidate') {
    // A roleplay ID is not an access credential. The candidate portal uses
    // startCandidateRoleplay() to revalidate ownership and rebind the
    // HttpOnly roleplay_session cookie before any session can be opened.
    // Redirecting directly here caused 403 after a fresh login or browser.
    return '/candidate';
  }

  // Check onboarding state
  const onboarding = resolveOnboardingState(identity);

  if (onboarding.status !== 'COMPLETED') {
    // User needs to complete or resume onboarding
    const resumeParam = onboarding.status === 'IN_PROGRESS' ? '?resume=true' : '';
    return `/onboarding${resumeParam}`;
  }

  // Onboarding complete - check roleplay state
  switch (identity.roleplayState) {
    case 'INVITED':
    case 'STARTED':
    case 'IN_PROGRESS':
      // User has an active roleplay session - go to roleplay
      if (identity.roleplaySessionId) {
        return `/roleplays/${identity.roleplaySessionId}`;
      }
      // Fallback if no session ID
      return '/dashboard/roleplays';

    case 'SUBMITTED':
    case 'UNDER_REVIEW':
    case 'EVALUATED':
      // Roleplay submitted or under review - show dashboard with status
      return '/dashboard';

    case 'PASSED':
    case 'FAILED':
      // Roleplay completed with result - show dashboard
      return '/dashboard';

    case 'EXPIRED':
    case 'CANCELLED':
      // Roleplay expired/cancelled - show dashboard
      return '/dashboard';

    case 'NO_ROLEPLAY':
    default:
      // No roleplay - go to dashboard
      return '/dashboard';
  }
}