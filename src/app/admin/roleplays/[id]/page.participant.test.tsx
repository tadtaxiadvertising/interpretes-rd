// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  resolveIdentity: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  default: { roleplaySession: { findUnique: mocks.findUnique } },
}));
vi.mock('@/lib/identity/resolve-user', () => ({
  resolveCurrentIdentity: mocks.resolveIdentity,
}));
vi.mock('@/lib/roleplay/bilingual-opening-review', () => ({
  loadBilingualOpeningReview: vi.fn(async () => ({ state: 'not-required' })),
}));
vi.mock('@/components/roleplay/RoleplayOpeningReview', () => ({
  RoleplayOpeningReview: () => null,
}));
vi.mock('@/lib/roleplay', () => ({
  getAdminReviewUrl: vi.fn(),
  getSignedBilingualOpeningAudioUrl: vi.fn(),
}));
vi.mock('@/lib/roleplay-review', () => ({ resolveResponseAudioUrl: vi.fn() }));
vi.mock('@/lib/roleplay/admin-base-audio-playback', () => ({ resolveAdminBaseAudioPlaybackUrl: vi.fn() }));
vi.mock('./RoleplayEvaluationClient', () => ({
  RoleplayEvaluationClient: () => null,
}));

import RoleplayEvaluationPage from './page';

const candidate = { id: 5, name: 'Candidata sintética', email: 'candidate@example.test' };
const interpreter = { id: 7, name: 'Intérprete sintético', emailCorporativo: 'interpreter@example.test' };

async function markup(session: Record<string, unknown>) {
  mocks.findUnique.mockResolvedValue({
    id: 'session-synthetic',
    status: 'INVITED',
    scenarios: [],
    qaScore: null,
    submittedAt: null,
    ...session,
  });
  return renderToStaticMarkup(await RoleplayEvaluationPage({ params: Promise.resolve({ id: 'session-synthetic' }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveIdentity.mockResolvedValue({ role: 'admin' });
});

describe('Roleplay evaluation participant identity', () => {
  it('uses candidate ownership for historical rows with both participants', async () => {
    const html = await markup({
      interpreterId: 7,
      recruitmentCandidateId: 5,
      interpreter,
      recruitmentCandidate: candidate,
    });
    expect(html).toContain(candidate.name);
    expect(html).toContain(candidate.email);
    expect(html).toContain('>Candidato<');
    expect(html).not.toContain(interpreter.name);
    expect(html).not.toContain(interpreter.emailCorporativo);
  });

  it('renders an interpreter for an interpreter-only session', async () => {
    const html = await markup({
      interpreterId: 7,
      recruitmentCandidateId: null,
      interpreter,
      recruitmentCandidate: null,
    });
    expect(html).toContain(interpreter.name);
    expect(html).toContain(interpreter.emailCorporativo);
    expect(html).toContain('>Intérprete<');
  });

  it('does not fall back to an interpreter when candidate identity is missing', async () => {
    const html = await markup({
      interpreterId: 7,
      recruitmentCandidateId: 5,
      interpreter,
      recruitmentCandidate: null,
    });
    expect(html).toContain('Desconocido');
    expect(html).not.toContain(interpreter.name);
    expect(html).not.toContain(interpreter.emailCorporativo);
  });

  it('does not assign a participant type to an orphaned session', async () => {
    const html = await markup({
      interpreterId: null,
      recruitmentCandidateId: null,
      interpreter: null,
      recruitmentCandidate: null,
    });
    expect(html).toContain('Desconocido');
    expect(html).not.toContain('>Candidato<');
    expect(html).not.toContain('>Intérprete<');
  });
});
