import { createHash } from 'node:crypto';

export type DocumentEvidenceMode = 'compatibility' | 'required' | 'invalid';

export function documentEvidenceMode(): DocumentEvidenceMode {
  const mode = process.env.RECRUITMENT_DOCUMENT_SCAN_MODE;
  if (mode === undefined || mode === '' || mode === 'disabled') return 'compatibility';
  return mode === 'required' ? 'required' : 'invalid';
}

type DocumentBinding = {
  id: string;
  type: string;
  storagePath: string;
  size: number;
  mimeType: string;
};
type EvidenceEvent = {
  actorType: string;
  fromStatus: string | null;
  toStatus: string;
  createdAt: Date;
  metadata: unknown;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** A necessary metadata check, NOT proof of current object bytes or scanner freshness.
 * Scope events to the authorized application before calling this helper.
 * Missing, ambiguous or malformed evidence fails closed.
 */
export function matchingDocumentDigest(
  document: DocumentBinding,
  events: readonly EvidenceEvent[],
  now = new Date(),
): string | null {
  const matches = events.filter(event => record(event.metadata)?.documentId === document.id);
  if (matches.length !== 1) return null;
  const event = matches[0];
  const metadata = record(event.metadata);
  const evidence = record(metadata?.scanEvidence);
  if (!evidence || metadata?.documentType !== document.type ||
      !['candidate', 'interpreter'].includes(event.actorType) ||
      event.fromStatus === null || event.fromStatus !== event.toStatus ||
      !['CV', 'IDENTITY'].includes(document.type) ||
      !Number.isSafeInteger(document.size) || document.size <= 0 || document.size > 10 * 1024 * 1024 ||
      typeof document.storagePath !== 'string' || !document.storagePath ||
      evidence.version !== 1 || evidence.verdict !== 'clean' || evidence.engine !== 'clamd' ||
      typeof evidence.sha256 !== 'string' || !SHA256.test(evidence.sha256) ||
      evidence.size !== document.size || evidence.mimeType !== document.mimeType ||
      evidence.objectKeySha256 !== createHash('sha256').update(document.storagePath, 'utf8').digest('hex') ||
      typeof evidence.checkedAt !== 'string') return null;
  const checkedAt = new Date(evidence.checkedAt);
  if (!Number.isFinite(checkedAt.getTime()) || checkedAt.toISOString() !== evidence.checkedAt ||
      !Number.isFinite(event.createdAt.getTime()) || !Number.isFinite(now.getTime())) return null;
  return checkedAt <= event.createdAt && event.createdAt <= now ? evidence.sha256 : null;
}

export function hasMatchingDocumentEvidence(
  document: DocumentBinding, events: readonly EvidenceEvent[], now = new Date(),
): boolean {
  return matchingDocumentDigest(document, events, now) !== null;
}

export const DOCUMENT_EVIDENCE_SELECT = {
  actorType: true, fromStatus: true, toStatus: true, createdAt: true, metadata: true,
} as const;

export function documentEvidenceWhere(applicationId: string, documentId: string) {
  return { applicationId, eventType: 'DOCUMENT_UPLOADED' as const, metadata: { path: ['documentId'], equals: documentId } };
}
