// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { readRoleplayCreationCiTarget } from '../../../../../scripts/roleplay-creation-ci-target.mjs';

// Only the authenticated admin boundary is mocked; the route, Prisma
// client, transaction, SQL constraints and independent observer are real.
vi.mock('@/lib/api-auth', () => ({ guardApiAuth: vi.fn(async () => null) }));
vi.unmock('@/lib/prisma');

import prisma from '@/lib/prisma';
import { POST } from './route';

const enabled = process.env.CI_INCENTIVE_CONFIG_POSTGRES === 'true';
const keys = ['tier19_hours', 'tier19_bonus', 'tier20_hours', 'tier20_bonus'];
const initial = ['100', '50', '150', '75'];
type Tier = { tierNumber: number; hours: number; bonus: number };
const request = (tiers: Tier[]) => new Request('https://synthetic.invalid/api/config/incentives', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ tiers }),
});

describe.skipIf(!enabled)('real PostgreSQL incentive configuration atomicity', () => {
  it('commits complete batches, rolls back on a final SQL failure, and serializes competing batches', async () => {
    // Fail, rather than skip, if the explicit opt-in has an unsafe target.
    if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('GitHub Actions fixture required');
    const target = readRoleplayCreationCiTarget(process.env);
    if (target.database !== 'interpreters_e2e') throw new Error('Dedicated CI database required');
    const observer = new Client(target);
    let connected = false;
    let ownsFixtures = false;
    let constraintInstalled = false;
    let lockHeld = false;
    let pending: Promise<Response[]> | undefined;
    const snapshot = async () => {
      const result = await observer.query<{ key: string; value: string }>(
        'SELECT key, value FROM public.system_configs WHERE key = ANY($1::text[])', [keys],
      );
      const byKey = new Map(result.rows.map(row => [row.key, row.value]));
      return keys.map(key => byKey.get(key));
    };
    const batchA = [{ tierNumber: 20, hours: 220, bonus: 120 }, { tierNumber: 19, hours: 200, bonus: 100 }];
    const batchB = [{ tierNumber: 19, hours: 300, bonus: 150 }, { tierNumber: 20, hours: 320, bonus: 170 }];
    try {
      await observer.connect();
      connected = true;
      const identity = await observer.query<{ database: string; version: string; port: number }>(
        "SELECT current_database() AS database, current_setting('server_version_num') AS version, inet_server_port() AS port",
      );
      expect(identity.rows[0]?.database).toBe(target.database);
      expect(identity.rows[0]?.port).toBe(target.port);
      // The digest-pinned deploy.yml CI service is PostgreSQL 16 (16.16 observed).
      // Keep the major-version assertion; do not certify an arbitrary target.
      expect(identity.rows[0]?.version).toMatch(/^16\d{4}$/);
      console.log('Isolated PostgreSQL server_version_num:', identity.rows[0]?.version);
      // Never overwrite an existing configuration, even in a CI database.
      expect(await snapshot()).toEqual([undefined, undefined, undefined, undefined]);
      await prisma.systemConfig.createMany({
        data: keys.map((key, i) => ({ key, value: initial[i] })),
      });
      ownsFixtures = true;
      expect(await snapshot()).toEqual(initial);

      const successful = await POST(request(batchA));
      expect(successful.status).toBe(200);
      expect(successful.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await successful.json()).toMatchObject({
        success: true, results: [
          { hoursRecord: { key: 'tier20_hours', value: '220' }, bonusRecord: { value: '120' } },
          { hoursRecord: { key: 'tier19_hours', value: '200' }, bonusRecord: { value: '100' } },
        ],
      });
      const beforeFailure = await snapshot();
      expect(beforeFailure).toEqual(['200', '100', '220', '120']);

      // The last of four ordered upserts fails at the actual DB boundary.
      // The first three must not survive; no mock can manufacture rollback.
      await observer.query("ALTER TABLE public.system_configs ADD CONSTRAINT ci_incentive_atomicity_reject CHECK (key <> 'tier20_bonus' OR value <> '999')");
      constraintInstalled = true;
      const rejected = await POST(request([
        { tierNumber: 19, hours: 400, bonus: 200 },
        { tierNumber: 20, hours: 420, bonus: 999 },
      ]));
      expect(rejected.status).toBe(500);
      expect(rejected.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await rejected.json()).toEqual({ success: false, error: 'Failed to save incentive config' });
      expect(await snapshot()).toEqual(beforeFailure);
      console.log('PASS: fourth upsert rejected and entire incentive batch rolled back');
      await observer.query('ALTER TABLE public.system_configs DROP CONSTRAINT ci_incentive_atomicity_reject');
      constraintInstalled = false;

      // Force actual overlap: a separate session holds the writer lock while
      // both routes are started. Release only after observing lock contention.
      await observer.query('BEGIN');
      lockHeld = true;
      await observer.query('SELECT pg_advisory_xact_lock(731912, 1846)');
      const competingA = [{ tierNumber: 20, hours: 520, bonus: 220 }, { tierNumber: 19, hours: 500, bonus: 200 }];
      pending = Promise.all([POST(request(competingA)), POST(request(batchB))]);
      try {
        const deadline = Date.now() + 2500;
        let blocked = false;
        while (Date.now() < deadline) {
          // PostgreSQL can cache activity statistics within a transaction.
          await observer.query('SELECT pg_stat_clear_snapshot()');
          const waiting = await observer.query<{ count: string }>(
            "SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query ILIKE '%pg_advisory_xact_lock%'",
          );
          if (Number(waiting.rows[0]?.count) >= 2) { blocked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        expect(blocked).toBe(true);
        expect(await snapshot()).toEqual(beforeFailure);
        console.log('PASS: two concurrent route sessions observed waiting on locks');
      } finally {
        await observer.query('ROLLBACK');
        lockHeld = false;
      }
      const responses = await pending;
      pending = undefined;
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      for (const response of responses) expect((await response.json()).success).toBe(true);
      const final = await snapshot();
      expect([['500', '200', '520', '220'], ['300', '150', '320', '170']]).toContainEqual(final);
      console.log('PASS: both concurrent batches committed; final values belong to one complete batch');
      // Disjoint tier updates can still conflict globally. Exactly one may
      // commit when they propose the same new threshold with different bonuses.
      const disjoint = await Promise.all([
        POST(request([{ tierNumber: 19, hours: 777, bonus: 222 }])),
        POST(request([{ tierNumber: 20, hours: 777, bonus: 333 }])),
      ]);
      expect(disjoint.map(response => response.status).sort()).toEqual([200, 409]);
      const afterDisjoint = await snapshot();
      expect(afterDisjoint.filter((value, index) => index % 2 === 0 && value === '777')).toHaveLength(1);
      console.log('PASS: disjoint competing tiers cannot commit contradictory thresholds');
    } finally {
      try {
        if (lockHeld) await observer.query('ROLLBACK');
        if (pending) await Promise.allSettled([pending]);
        if (constraintInstalled) await observer.query('ALTER TABLE public.system_configs DROP CONSTRAINT ci_incentive_atomicity_reject');
        if (ownsFixtures) await prisma.systemConfig.deleteMany({ where: { key: { in: keys } } });
      } finally {
        try { if (connected) await observer.end(); }
        finally { if (ownsFixtures) await prisma.$disconnect(); }
      }
    }
  }, 30_000);
});
