// CI-only prototype; not imported by any production service.
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { readRoleplayCreationCiTarget } from './roleplay-creation-ci-target.mjs';
import { notificationEventRow } from '../src/lib/notifications/notification-event-row';
import { audioFailureEventRow } from '../src/lib/notifications/notify-audio-job-failures';

export function ciOutboxNotice(database: string, eventId: string, userId: string) {
  assert.match(database, /^rp_worker_ci_[a-f0-9]{12}$/);
  assert.match(eventId, /^[1-9][0-9]{0,18}$/);
  return notificationEventRow({
    userId, eventKey: 'ci.roleplay.audio.outbox.v1:' + database + ':' + eventId,
    category: 'roleplay', type: 'error',
    title: 'Procesamiento de audio fallido',
    message: 'Una conversión agotó sus intentos. Revisa los trabajos fallidos en la cola de audio.',
    link: '/admin/roleplay-audio-jobs',
  });
}

/** Caller must supply an active transaction from the guarded disposable
 * harness. Do not catch failures inside the transaction or emit external
 * notifications. The returned IDs are tentative until commit. */
export async function deliverCiAudioOutboxBatch(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw' | 'userProfile' | 'notification'>,
  database: string, limit = 50,
  mode: 'isolated-event' | 'legacy-compatible' = 'isolated-event',
): Promise<string[]> {
  readRoleplayCreationCiTarget(process.env);
  assert.match(database, /^rp_worker_ci_[a-f0-9]{12}$/);
  assert.ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= 50);
  assert.ok(mode === 'isolated-event' || mode === 'legacy-compatible');
  const identity = await tx.$queryRaw<Array<{name: string}>>`
    SELECT current_database() AS name
  `;
  assert.equal(identity[0]?.name, database);
  await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
  await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
  const events = await tx.$queryRaw<Array<{id: string; jobId: string; failedAtIso: string}>>`
    SELECT event_id::text AS id, job_id AS "jobId",
      to_char(failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "failedAtIso"
    FROM ci_audio_outbox.events
    WHERE delivered_at IS NULL
    ORDER BY event_id
    FOR UPDATE SKIP LOCKED
    LIMIT ${limit}
  `;
  if (!events.length) return [];
  const recipients = await tx.userProfile.findMany({
    where: {role: {equals: 'admin', mode: 'insensitive'}},
    select: {id: true}, orderBy: {id: 'asc'}, take: 101,
  });
  // Never acknowledge an event when no eligible recipient exists, and
  // never silently truncate a recipient list.
  if (!recipients.length) return [];
  if (recipients.length > 100) throw new Error('CI outbox recipient budget exceeded');
  for (const event of events) {
    // Only bridge an unambiguous captured legacy identity. Date.toISOString
    // has millisecond precision, so compare at that precision in PostgreSQL.
    // This does not prevent a later capture from colliding with an earlier
    // event. Such a later event must stay pending for independent review.
    if (mode === 'legacy-compatible') {
      // Compare persisted values entirely inside PostgreSQL. Do not bind
      // a driver-converted Date back into a timestamptz comparison.
      const matches = await tx.$queryRaw<Array<{n: number}>>`
        SELECT count(*)::int AS n
        FROM ci_audio_outbox.events AS other
        JOIN ci_audio_outbox.events AS selected
          ON other.job_id=selected.job_id
          AND date_trunc('milliseconds',other.failed_at)=date_trunc('milliseconds',selected.failed_at)
        WHERE selected.event_id=${BigInt(event.id)}
      `;
      if (matches[0]?.n !== 1) throw new Error('CI outbox ambiguous legacy identity');
    }
    const failedAt = new Date(event.failedAtIso);
    if (!Number.isFinite(failedAt.getTime()) || failedAt.toISOString() !== event.failedAtIso)
      throw new Error('CI outbox invalid canonical timestamp');
    const expected = recipients.map(user => mode === 'legacy-compatible'
      ? audioFailureEventRow(user.id,{id:event.jobId,failedAt})
      : ciOutboxNotice(database,event.id,user.id));
    await tx.notification.createMany({data: expected, skipDuplicates: true});
    const observed = await tx.notification.findMany({
      where: {id: {in: expected.map(row => row.id)}},
      select: {id: true, userId: true, title: true, message: true, category: true, type: true, link: true},
    });
    const byId = new Map(observed.map(row => [row.id, row]));
    if (observed.length !== expected.length) throw new Error('CI outbox notification count mismatch');
    for (const row of expected) {
      const actual = byId.get(row.id);
      if (!actual || actual.userId !== row.userId || actual.title !== row.title ||
          actual.message !== row.message || actual.category !== row.category ||
          actual.type !== row.type || actual.link !== row.link)
        throw new Error('CI outbox notification identity mismatch');
    }
    const updated = await tx.$executeRaw`
      UPDATE ci_audio_outbox.events SET delivered_at=clock_timestamp()
      WHERE event_id=${BigInt(event.id)} AND delivered_at IS NULL
    `;
    if (updated !== 1) throw new Error('CI outbox acknowledgement mismatch');
  }
  return events.map(event => event.id);
}
