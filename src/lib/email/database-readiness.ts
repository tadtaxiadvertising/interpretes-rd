import type { Prisma } from '@prisma/client';

export type EmailDatabaseReadiness = { status: 'not_installed' | 'permission_mismatch' | 'ready' | 'unavailable' };
type Row = { delivery: boolean; binding: boolean; runtimeAccess: boolean; privateAccess: boolean; rls: boolean; policiesAvailable: boolean; mailboxProof: boolean };

/** Metadata only, using the actual Next.js database connection. No rows or secrets. */
export async function readEmailDatabaseReadiness(db: Pick<Prisma.TransactionClient, '$queryRaw'>): Promise<EmailDatabaseReadiness> {
  try {
    const [row] = await db.$queryRaw<Row[]>`
      WITH objects AS (
        SELECT to_regnamespace('private_email') AS ns,
          to_regclass('private_email.recruitment_delivery') AS d,
          to_regclass('private_email.candidate_account_binding') AS b
      )
      SELECT d IS NOT NULL AS delivery, b IS NOT NULL AS binding,
        COALESCE(has_schema_privilege(current_user, ns, 'USAGE')
          AND has_table_privilege(current_user, d, 'SELECT')
          AND has_table_privilege(current_user, d, 'INSERT')
          AND has_table_privilege(current_user, d, 'UPDATE')
          AND has_table_privilege(current_user, b, 'SELECT')
          AND has_table_privilege(current_user, b, 'INSERT')
          AND has_table_privilege(current_user, b, 'UPDATE'), false) AS "runtimeAccess",
        NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role')
          AND (has_schema_privilege(r.oid, ns, 'USAGE') OR has_table_privilege(r.oid, d, 'SELECT,INSERT,UPDATE,DELETE')
            OR has_table_privilege(r.oid, b, 'SELECT,INSERT,UPDATE,DELETE'))) AS "privateAccess",
        COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = d), false)
          AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = b), false) AS rls
        -- A superuser or BYPASSRLS connection never evaluates policies, so
        -- row_security_active() is false and the policy check below would pass
        -- vacuously. Do not report policy coverage as available in that case.
        , COALESCE((SELECT NOT (rolsuper OR rolbypassrls) FROM pg_roles WHERE rolname = current_user), false)
          AND NOT EXISTS (
          SELECT 1 FROM (VALUES (d, 'r'), (d, 'a'), (d, 'w'), (b, 'r'), (b, 'a'), (b, 'w')) AS required(table_oid, command)
          WHERE row_security_active(required.table_oid)
            AND NOT EXISTS (
              SELECT 1 FROM pg_policy p
              WHERE p.polrelid = required.table_oid AND p.polpermissive
                AND (p.polcmd::text = required.command OR p.polcmd = '*')
                AND EXISTS (SELECT 1 FROM unnest(p.polroles) AS permitted(role_oid)
                  WHERE CASE WHEN permitted.role_oid = 0 THEN true
                    ELSE pg_has_role(current_user, permitted.role_oid, 'USAGE') END)
            )
        ) AS "policiesAvailable"
        , (SELECT count(*) = 6 FROM pg_attribute WHERE attrelid = b AND NOT attisdropped
          AND attname IN ('verified_email','mailbox_verified_at','challenge_email','challenge_hash','challenge_issued_at','challenge_expires_at')) AS "mailboxProof"
      FROM objects
    `;
    if (!row) return { status: 'unavailable' };
    if (!row.delivery || !row.binding || !row.mailboxProof) return { status: 'not_installed' };
    if (!row.runtimeAccess || !row.privateAccess || !row.rls || !row.policiesAvailable) return { status: 'permission_mismatch' };
    return { status: 'ready' };
  } catch {
    return { status: 'unavailable' };
  }
}
