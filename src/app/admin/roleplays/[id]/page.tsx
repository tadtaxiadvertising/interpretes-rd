import React from 'react';
import { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { resolveCurrentIdentity } from '@/lib/identity/resolve-user';
import { loadBilingualOpeningReview } from '@/lib/roleplay/bilingual-opening-review';
import { RoleplayOpeningReview } from '@/components/roleplay/RoleplayOpeningReview';
import prisma from '@/lib/prisma';
import { getAdminReviewUrl, getSignedBilingualOpeningAudioUrl } from '@/lib/roleplay';
import { resolveResponseAudioUrl } from '@/lib/roleplay-review';
import { resolveAdminBaseAudioPlaybackUrl } from '@/lib/roleplay/admin-base-audio-playback';
import { RoleplayEvaluationClient } from './RoleplayEvaluationClient';
import { formatDate } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Evaluación de roleplay',
  description: 'Evalúa una sesión de roleplay',
};

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function RoleplayEvaluationPage({ params }: PageProps) {
  const identity = await resolveCurrentIdentity();
  if (!identity) redirect('/login');
  if (identity.role !== 'admin') redirect('/dashboard');
  const { id } = await params;

  const session = await prisma.roleplaySession.findUnique({
    where: { id },
    include: {
      interpreter: { select: { id: true, name: true, externalId: true, emailCorporativo: true } },
      recruitmentCandidate: { select: { id: true, name: true, email: true } },
      scenarios: {
        orderBy: { order: 'asc' },
        include: { responses: true },
      },
      qaScore: true,
    },
  });

  if (!session) {
    notFound();
  }

  // Candidate-owned sessions take precedence over a provisional interpreter
  // retained in legacy rows, as in the server-side assignment ownership rules.
  const candidateOwned = session.recruitmentCandidateId !== null;
  const interpreterOwned = !candidateOwned && session.interpreterId !== null;
  const participantName = candidateOwned
    ? session.recruitmentCandidate?.name
    : interpreterOwned ? session.interpreter?.name : null;
  const participantEmail = candidateOwned
    ? session.recruitmentCandidate?.email
    : interpreterOwned ? session.interpreter?.emailCorporativo : null;
  const participantType = candidateOwned
    ? 'Candidato'
    : interpreterOwned ? 'Intérprete' : 'Sin participante';

  const opening = await loadBilingualOpeningReview(prisma, session.id, getSignedBilingualOpeningAudioUrl);

  // Sign first-party base clips as well as participant responses. The
  // originally stored public URL is not a reliable playback URL for private
  // Storage buckets, and this page must never cache short-lived signatures.
  const storageUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const scenarios = await Promise.all(
    session.scenarios.map(async (scenario) => ({
      ...scenario,
      baseAudioUrl: await resolveAdminBaseAudioPlaybackUrl(
        scenario.baseAudioUrl,
        storageUrl,
        getAdminReviewUrl,
      ),
      responses: await Promise.all(
        scenario.responses.map(async (response) => ({
          ...response,
          reviewAudioUrl: await resolveResponseAudioUrl(response, getAdminReviewUrl),
        }))
      ),
    }))
  );

  return (
    <div className="min-h-screen bg-slate-950 py-12 px-4">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-3xl font-bold text-white mb-2">Evaluación de roleplay</h1>
            <p className="text-gray-400">Sesión: {session.id.slice(0, 12)}...</p>
          </div>
          <div className="flex items-center gap-4">
            <span className={`px-3 py-1 rounded-full text-xs font-bold ${
              session.status === 'EVALUATED' 
                ? 'bg-green-500/10 text-green-400' 
                : 'bg-yellow-500/10 text-yellow-400'
            }`}>
              {session.status}
            </span>
          </div>
        </div>

        {/* Participante Info */}
        <div className="glass p-6 rounded-2xl border border-white/5 mb-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <h3 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-2">Participante</h3>
              <p className="text-lg font-bold text-white">
                {participantName || 'Desconocido'}
              </p>
              <p className="text-sm text-gray-400 mt-1">
                {participantEmail || ''}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                {participantType}
              </p>
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-2">Estado</h3>
              <p className="text-lg font-bold text-white">
                {session.status}
                {session.status === 'EVALUATED' && session.evaluatedAt && ` • ${formatDate(session.evaluatedAt)}`}
              </p>
              {session.submittedAt && (
                <p className="text-sm text-gray-400 mt-1">Enviada: {formatDate(session.submittedAt)}</p>
              )}
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-2">Escenarios</h3>
              <p className="text-lg font-bold text-white">
                {session.scenarios.length}
              </p>
              <p className="text-sm text-gray-400 mt-1">
                {session.scenarios.filter(s => s.responses.length > 0).length} completados
              </p>
            </div>
          </div>
        </div>

        <RoleplayOpeningReview opening={opening} />

        {/* Escenarios Evaluation */}
        {scenarios.length > 0 && (
          <div className="space-y-6">
            {scenarios.map((scenario, index) => (
              <ScenarioEvaluationCard 
                key={scenario.id}
                scenario={scenario}
                scenarioIndex={index + 1}
                totalEscenarios={scenarios.length}
                isEvaluated={session.status === 'EVALUATED'}
              />
            ))}
            <RoleplayEvaluationClient
              sessionId={session.id}
              isEvaluated={session.status === 'EVALUATED' || session.qaScoreId !== null}
              existingScore={session.qaScore ? {
                protocolScore: Number(session.qaScore.protocolScore ?? 0),
                interpretationScore: Number(session.qaScore.interpretationScore ?? 0),
                languageScore: Number(session.qaScore.languageScore ?? 0),
                serviceScore: Number(session.qaScore.serviceScore ?? 0),
                technicalScore: Number(session.qaScore.technicalScore ?? 0),
                totalScore: Number(session.qaScore.totalScore ?? 0),
                criticalError: session.qaScore.criticalError === true,
                actionRequired: session.qaScore.accionRequerida ?? '',
              } : null}
              requiresOpeningReview={opening.state === 'confirmed'}
              openingReviewUnavailable={opening.state === 'pending' || opening.state === 'unavailable' || (opening.state === 'confirmed' && !opening.audioUrl)}
            />
          </div>
        )}

        {!scenarios.length && (
          <div className="glass p-12 rounded-3xl border border-white/5 text-center">
            <p className="text-gray-400">No hay escenarios configurados para esta sesión.</p>
          </div>
        )}
      </div>
    </div>
  );
}

interface ScenarioEvaluationCardProps {
  scenario: any;
  scenarioIndex: number;
  totalEscenarios: number;
  isEvaluated: boolean;
}

function ScenarioEvaluationCard({ 
  scenario, 
  scenarioIndex, 
  totalEscenarios,
  isEvaluated
}: ScenarioEvaluationCardProps) {
  const response = scenario.responses[0];
  const hasResponse = !!response;
  const hasSelfAssessment = !!response?.selfScore;

  return (
    <div className="glass p-6 rounded-2xl border border-white/5">
      {/* Escenario Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 bg-blue-500/10 rounded-xl flex items-center justify-center">
            <span className="text-blue-400 font-bold text-lg">{scenarioIndex}</span>
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">{scenario.title || `Escenario ${scenarioIndex}`}</h3>
            <p className="text-sm text-gray-400">
              {scenario.durationLimitSec ? `Límite de tiempo: ${Math.floor(scenario.durationLimitSec / 60)}:${(scenario.durationLimitSec % 60).toString().padStart(2, '0')}` : 'Límite por defecto (5:00 máx.)'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {hasResponse && (
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-green-500/10 text-green-400">
              Respuesta registrada
            </span>
          )}
          {hasSelfAssessment && (
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-blue-500/10 text-blue-400">
              Autoevaluada
            </span>
          )}
          {isEvaluated && (
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-purple-500/10 text-purple-400">
              Evaluado
            </span>
          )}
        </div>
      </div>

      {/* Audio Players */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
        {/* Base Audio */}
        <div className="glass p-4 rounded-xl border border-white/5 bg-slate-900/40">
          <h4 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-3 flex items-center gap-2">
            <span className="w-5 h-5 bg-blue-500/10 rounded-lg flex items-center justify-center">
              <svg className="w-4 h-4 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
            </span>
            Audio base
          </h4>
          {scenario.baseAudioUrl ? (
            <audio
              src={scenario.baseAudioUrl}
              controls
              className="w-full"
            />
          ) : (
            <p className="text-sm text-amber-300" role="alert">
              Audio base no disponible para reproducción.
            </p>
          )}
        </div>

        {/* Response Audio */}
        <div className="glass p-4 rounded-xl border border-white/5 bg-slate-900/40">
          <h4 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-3 flex items-center gap-2">
            <span className="w-5 h-5 bg-green-500/10 rounded-lg flex items-center justify-center">
              <svg className="w-4 h-4 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
            </span>
            Respuesta del intérprete
          </h4>
          {hasResponse ? (
            <audio src={response.reviewAudioUrl ?? undefined} controls className="w-full" />
          ) : (
            <div className="w-full h-20 flex items-center justify-center text-gray-500">
              Aún no hay respuesta registrada
            </div>
          )}
        </div>
      </div>

      {/* Self-Assessment */}
      {hasSelfAssessment && (
        <div className="glass p-4 rounded-xl border border-white/5 mb-6">
          <h4 className="text-sm font-bold text-gray-400 uppercase tracking-wider mb-3 flex items-center gap-2">
            <svg className="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            Autoevaluación
          </h4>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[
              { key: 'protocol', label: 'Protocolo', weight: '35%' },
              { key: 'interpretation', label: 'Interpretación', weight: '40%' },
              { key: 'language', label: 'Idioma', weight: '15%' },
              { key: 'service', label: 'Servicio', weight: '5%' },
              { key: 'technical', label: 'Técnico', weight: '5%' },
            ].map(({ key, label, weight }) => (
              <div key={key} className="text-center">
                <p className="text-xs text-gray-500 mb-1">{label} ({weight})</p>
                <p className="text-2xl font-bold text-white">
                  {response.selfScore?.[key] ?? '—'}
                </p>
              </div>
            ))}
          </div>
          {response.selfScore?.criticalError && (
            <div className="mt-4 p-3 bg-red-500/10 border border-red-500/20 rounded-xl">
              <p className="text-red-400 font-bold">⚠ Error crítico detectado</p>
            </div>
          )}
          {response.selfNotes && (
            <div className="mt-4">
              <p className="text-xs text-gray-500 mb-1">Notas:</p>
              <p className="text-sm text-gray-300">{response.selfNotes}</p>
            </div>
          )}
        </div>
      )}


    </div>
  );
}
