import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { requireRole } from '@/lib/auth-rbac';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';

type Db = Pick<PrismaClient, '$transaction'>;
type Context = {
  candidateId: number; sessionId: string; applicationVersion: number;
  sessionRevision: string; sessionStatus: string; applicationStatus: string;
  initialIndex: boolean; sessionAudioAbsent: boolean; evaluationAbsent: boolean;
  scenarioCount: string; allScenarioAudioEmpty: boolean;
  accessCount: string; validatedExpiredUnused: boolean;
  responsesAbsent: boolean; jobsAbsent: boolean; otherAttemptsAbsent: boolean;
  openingSchemaPresent: boolean; sequentialSchemaPresent: boolean;
  groupSchemaPresent: boolean; reservationSchemaPresent: boolean;
};
const fail = (reason: 'invalid-input' | 'permission-unavailable' | 'unverified-context' | 'unavailable') =>
  Object.freeze({ reviewed: false as const, reason, activationAuthorized: false as const });
const validId = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const flags = ['initialIndex','sessionAudioAbsent','evaluationAbsent','allScenarioAudioEmpty',
  'validatedExpiredUnused','responsesAbsent','jobsAbsent','otherAttemptsAbsent',
  'openingSchemaPresent','sequentialSchemaPresent','groupSchemaPresent','reservationSchemaPresent'] as const;

/**
 * Admin-only experimental READ review, not a Server Action or recovery API.
 * Only existing RBAC ADMIN identity may inspect one owned candidate/session
 * pair; never accept actor identity or verified evidence from browser input.
 * Optional schema presence is diagnostic only. No grant, plan or activation.
 */
export async function reviewIncompleteCandidateRecovery(db: Db, input: unknown) {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== 2 || !Object.prototype.hasOwnProperty.call(input,'candidateId') ||
      !Object.prototype.hasOwnProperty.call(input,'sessionId')) return fail('invalid-input');
    const { candidateId, sessionId } = input as { candidateId: unknown; sessionId: unknown };
    if (typeof candidateId !== 'number' || !Number.isSafeInteger(candidateId) ||
      candidateId < 1 || candidateId > 2147483647 || !validId(sessionId)) return fail('invalid-input');
    const actor = await requireRole('ADMIN');
    if (!validId(actor.id) || actor.role !== 'ADMIN') return fail('permission-unavailable');
    return await db.$transaction(async tx => {
      const scope = await tx.$queryRaw<{ actorId: string }[]>`
        SELECT id AS "actorId" FROM public.rbac_users
        WHERE id=${actor.id} AND role::text='ADMIN'
          AND NOT pg_catalog.row_security_active('public.rbac_users'::regclass)
      `;
      if (scope.length !== 1 || scope[0].actorId !== actor.id) return fail('permission-unavailable');
      const rows = await tx.$queryRaw<Context[]>`
        SELECT s.recruitment_candidate_id AS "candidateId",s.id AS "sessionId",
          a.version AS "applicationVersion",s.updated_at::text AS "sessionRevision",
          s.status::text AS "sessionStatus",a.status::text AS "applicationStatus",
          s.current_scenario_index=0 AS "initialIndex",
          (s.base_audio_url='' AND coalesce(s.base_audio_path,'')='' AND coalesce(s.recorded_audio_url,'')='') AS "sessionAudioAbsent",
          (s.evaluator_id IS NULL AND s.qa_score_id IS NULL AND s.submitted_at IS NULL
            AND s.evaluated_at IS NULL AND s.completed_at IS NULL AND s.review_started_at IS NULL
            AND a.hired_interpreter_id IS NULL AND a.completed_at IS NULL) AS "evaluationAbsent",
          (SELECT count(*)::text FROM public.roleplay_scenarios c WHERE c.session_id=s.id) AS "scenarioCount",
          NOT EXISTS(SELECT 1 FROM public.roleplay_scenarios c WHERE c.session_id=s.id AND c.base_audio_url IS DISTINCT FROM '') AS "allScenarioAudioEmpty",
          (SELECT count(*)::text FROM public.roleplay_access x WHERE x.session_id=s.id) AS "accessCount",
          EXISTS(SELECT 1 FROM public.roleplay_access x WHERE x.session_id=s.id
            AND x.validated_at IS NOT NULL AND x.started_at IS NULL AND x.used_at IS NULL
            AND x.expires_at<=transaction_timestamp()) AS "validatedExpiredUnused",
          NOT EXISTS(SELECT 1 FROM public.roleplay_responses r JOIN public.roleplay_scenarios c ON c.id=r.scenario_id WHERE c.session_id=s.id) AS "responsesAbsent",
          NOT EXISTS(SELECT 1 FROM public.roleplay_audio_jobs j WHERE j.session_id=s.id OR EXISTS(
            SELECT 1 FROM public.roleplay_scenarios c WHERE c.id=j.scenario_id AND c.session_id=s.id)) AS "jobsAbsent",
          NOT EXISTS(SELECT 1 FROM public.roleplay_sessions other WHERE other.recruitment_candidate_id=s.recruitment_candidate_id
            AND other.id<>s.id AND other.status::text NOT IN ('CANCELLED','EXPIRED')) AS "otherAttemptsAbsent",
          (to_regclass('public.roleplay_bilingual_openings') IS NOT NULL OR
            to_regclass('public.roleplay_bilingual_opening_reservations') IS NOT NULL OR
            EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.roleplay_sessions'::regclass
              AND attname='requires_bilingual_opening' AND NOT attisdropped)) AS "openingSchemaPresent",
          (to_regclass('public.roleplay_project_assignments') IS NOT NULL OR
            EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.roleplay_sessions'::regclass
              AND attname='sequential_owner_key' AND NOT attisdropped)) AS "sequentialSchemaPresent",
          EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.roleplay_sessions'::regclass
            AND attname IN ('group_actor_user_id','group_request_key') AND NOT attisdropped) AS "groupSchemaPresent",
          (to_regclass('public.roleplay_upload_reservations') IS NOT NULL) AS "reservationSchemaPresent"
        FROM public.roleplay_sessions s
        JOIN public.recruitment_applications a ON a.candidate_id=s.recruitment_candidate_id
        JOIN public.recruitment_candidates rc ON rc.id=s.recruitment_candidate_id
        WHERE s.id=${sessionId} AND s.recruitment_candidate_id=${candidateId}
          AND s.interpreter_id IS NULL
          AND NOT pg_catalog.row_security_active('public.recruitment_candidates'::regclass)
          AND NOT pg_catalog.row_security_active('public.recruitment_applications'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_sessions'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_scenarios'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_access'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_responses'::regclass)
          AND NOT pg_catalog.row_security_active('public.roleplay_audio_jobs'::regclass)
      `;
      const row = rows[0];
      if (rows.length !== 1 || row.candidateId !== candidateId || row.sessionId !== sessionId ||
        !Number.isSafeInteger(row.applicationVersion) || row.applicationVersion < 0 ||
        row.applicationVersion >= 2147483647 || typeof row.sessionRevision !== 'string' ||
        row.sessionRevision.length < 10 || row.sessionRevision.length > 80 ||
        typeof row.sessionStatus !== 'string' || typeof row.applicationStatus !== 'string' ||
        typeof row.scenarioCount !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(row.scenarioCount) ||
        !['0','1'].includes(row.accessCount) || flags.some(key => typeof row[key] !== 'boolean'))
        return fail('unverified-context');
      const matchesBaseline = row.sessionStatus === 'STARTED' && row.applicationStatus === 'ROLEPLAY_IN_PROGRESS' &&
        row.initialIndex && row.sessionAudioAbsent && row.evaluationAbsent &&
        row.scenarioCount !== '0' && row.allScenarioAudioEmpty && row.accessCount === '1' &&
        row.validatedExpiredUnused && row.responsesAbsent && row.jobsAbsent && row.otherAttemptsAbsent;
      // Only explicitly allowed scalar evidence; never spread driver rows.
      return Object.freeze({ reviewed: true as const, actorId: actor.id, candidateId, sessionId,
        applicationVersion: row.applicationVersion, sessionRevision: row.sessionRevision,
        matchesBaseline, requiresAdditionalReview: true as const,
        evidence: Object.freeze({ sessionStatus: row.sessionStatus, applicationStatus: row.applicationStatus,
          scenarioCount: row.scenarioCount, accessCount: row.accessCount,
          initialIndex: row.initialIndex, sessionAudioAbsent: row.sessionAudioAbsent,
          evaluationAbsent: row.evaluationAbsent, allScenarioAudioEmpty: row.allScenarioAudioEmpty,
          validatedExpiredUnused: row.validatedExpiredUnused, responsesAbsent: row.responsesAbsent,
          jobsAbsent: row.jobsAbsent, otherAttemptsAbsent: row.otherAttemptsAbsent,
          openingSchemaPresent: row.openingSchemaPresent, sequentialSchemaPresent: row.sequentialSchemaPresent,
          groupSchemaPresent: row.groupSchemaPresent, reservationSchemaPresent: row.reservationSchemaPresent }),
        activationAuthorized: false as const });
    }, { isolationLevel: 'RepeatableRead', timeout: 5000 });
  } catch (error) {
    console.error('[roleplay] Recovery review unavailable:', safeServerErrorCategory(error));
    return fail('unavailable');
  }
}
