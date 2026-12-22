// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  default: {
    roleplaySession: {
      count: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(),
    },
  },
}));
vi.mock('@/components/admin/SessionActions', () => ({
  SessionActions: () => null,
}));

import prisma from '@/lib/prisma';
import AdminRoleplaysPage from './page';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.roleplaySession.count).mockResolvedValue(0);
  vi.mocked(prisma.roleplaySession.groupBy).mockResolvedValue([] as never);
  vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([]);
});

describe('Roleplay administration in both themes', () => {
  it('uses semantic colors and legible filters, metrics and empty state', async () => {
    const html = renderToStaticMarkup(await AdminRoleplaysPage({
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain('Gestión de roleplays');
    expect(html).toContain('text-[var(--foreground)]');
    expect(html).toContain('text-[var(--text-secondary)]');
    expect(html).toContain('bg-[var(--theme-control-bg)]');
    expect(html).toContain('border-[var(--theme-control-border)]');
    expect(html).toContain('name="search"');
    expect(html).toContain('name="status"');
    expect(html).toContain('name="participantType"');
    expect(html).toContain('Todavía no hay sesiones de roleplay');
    expect(html).toContain('value="PASSED"');
    expect(html).toContain('Aprobado');
    expect(html).toContain('value="UNDER_REVIEW"');
    expect(html).toContain('En evaluación');
  });

  it('translates displayed session statuses but preserves the underlying status for actions', async () => {
    vi.mocked(prisma.roleplaySession.count).mockResolvedValue(1);
    vi.mocked(prisma.roleplaySession.groupBy).mockResolvedValue([
      { status: 'PASSED', _count: { _all: 1 } },
    ] as never);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([
      {
        id: 'roleplay-test-001', status: 'PASSED', interpreterId: 1, recruitmentCandidateId: null,
        createdAt: new Date('2026-11-20T12:00:00.000Z'),
        interpreter: { id: 1, name: 'Intérprete de prueba', emailCorporativo: 'test@example.test' },
        recruitmentCandidate: null,
        qaScore: { id: 9, totalScore: 95, criticalError: false },
      },
    ] as never);

    const html = renderToStaticMarkup(await AdminRoleplaysPage({
      searchParams: Promise.resolve({ status: 'PASSED' }),
    }));

    expect(html).toContain('Intérprete de prueba');
    expect(html).toContain('Aprobado');
    expect(html).not.toContain('>PASSED<');
    expect(html).toContain('bg-[var(--theme-track)]');
    expect(html).toContain('width:95%');
    expect(html).toContain('Ver evaluación');
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'PASSED' }),
      }),
    );
  });
  it('shows only the candidate owner, even when a historical interpreter is retained', async () => {
    const interpreter = { id: 7, name: 'Legacy interpreter', emailCorporativo: 'legacy@example.test', externalId: 'LEGACY-ID' };
    const candidate = { id: 9, name: 'Canonical candidate', email: 'candidate@example.test' };
    const row = { id: 'dual-owner', status: 'SUBMITTED', createdAt: new Date('2026-11-20T12:00:00Z'), qaScore: null, scenarios: [] };
    vi.mocked(prisma.roleplaySession.count).mockResolvedValue(3);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([
      { ...row, interpreterId: 7, recruitmentCandidateId: 9, interpreter, recruitmentCandidate: candidate },
      { ...row, id: 'missing-owner', interpreterId: 7, recruitmentCandidateId: 10, interpreter, recruitmentCandidate: null },
      { ...row, id: 'orphan-owner', interpreterId: null, recruitmentCandidateId: null, interpreter: null, recruitmentCandidate: null },
    ] as never);
    const html = renderToStaticMarkup(await AdminRoleplaysPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain(candidate.name);
    expect(html).toContain(candidate.email);
    expect(html.match(/>Candidato</g)).toHaveLength(2);
    expect(html).toContain('>Sin participante<');
    expect(html).not.toContain(interpreter.name);
    expect(html).not.toContain(interpreter.emailCorporativo);
    expect(html).not.toContain(interpreter.externalId);
    expect(html).not.toContain('>Intérprete<');
  });

  it('flags only active candidate exercises with missing or blank audio metadata, without changing their status', async () => {
    const fixture = (id: string, status: string, candidateId: number | null, scenarios: { baseAudioUrl: string }[]) => ({
      id, status, interpreterId: candidateId === null ? 1 : null, recruitmentCandidateId: candidateId, createdAt: new Date('2026-11-20T12:00:00.000Z'),
      interpreter: candidateId === null ? { id: 1, name: 'Fixture interpreter' } : null,
      recruitmentCandidate: candidateId === null ? null : { id: candidateId, name: 'Fixture candidate' },
      qaScore: null, scenarios,
    });
    vi.mocked(prisma.roleplaySession.count).mockResolvedValue(6);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([
      fixture('fixture-empty','STARTED',1,[{baseAudioUrl:''}]),
      fixture('fixture-missing','INVITED',2,[]),
      fixture('fixture-blank','IN_PROGRESS',3,[{baseAudioUrl:'   '}]),
      fixture('fixture-good','STARTED',4,[{baseAudioUrl:'https://fixture.invalid/audio.mp3'}]),
      fixture('fixture-draft','DRAFT',5,[]),
      fixture('fixture-interpreter','STARTED',null,[]),
    ] as never);
    const html = renderToStaticMarkup(await AdminRoleplaysPage({searchParams:Promise.resolve({})}));
    expect(html).toContain('3 ejercicios requieren revisión en esta página');
    expect(html.match(/Audio base incompleto/g)).toHaveLength(3);
    expect(html).toContain('Iniciado');
    expect(html).toContain('Invitación enviada');
    expect(html).toContain('En progreso');
    expect(html).not.toContain('https://fixture.invalid/audio.mp3');
    expect(prisma.roleplaySession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({scenarios:{select:{baseAudioUrl:true}}}),
    }));
  });

  it('does not show a warning for the clamped page when the requested page no longer exists', async () => {
    vi.mocked(prisma.roleplaySession.count).mockResolvedValue(1);
    vi.mocked(prisma.roleplaySession.findMany).mockResolvedValue([{
      id:'fixture-empty',status:'STARTED',recruitmentCandidateId:1,
      createdAt:new Date('2026-11-20T12:00:00.000Z'),scenarios:[],
    }] as never);
    const html = renderToStaticMarkup(await AdminRoleplaysPage({searchParams:Promise.resolve({page:'99'})}));
    expect(html).toContain('Esta página ya no existe');
    expect(html).not.toContain('ejercicio requiere revisión');
    expect(html).not.toContain('Audio base incompleto');
  });

});
