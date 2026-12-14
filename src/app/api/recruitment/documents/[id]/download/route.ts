import { validateAction } from '@/lib/auth/actions';
import prisma from '@/lib/prisma';
import { documentEvidenceMode, matchingDocumentDigest, DOCUMENT_EVIDENCE_SELECT, documentEvidenceWhere } from '@/lib/recruitment/document-scan-evidence';
import { findOwnedApplicationId, readVerifiedDocumentBytes } from '@/lib/recruitment/documents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const privateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Vary': 'Cookie, Authorization, Origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function denied(status: number) {
  return new Response('Documento no disponible.', { status, headers: privateHeaders });
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

/** Browser session only; never fall back to a cookie for explicit bearer auth. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (request.headers.has('authorization')) return denied(401);
    const auth = await validateAction(['admin', 'candidate', 'interpreter']);
    if ('error' in auth) return denied(401);
    const actor = auth.user;
    if (!['admin', 'candidate', 'interpreter'].includes(actor.role)) return denied(403);
    if (documentEvidenceMode() !== 'required') return denied(404);
    const { id } = await params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return denied(404);
    const applicationId = actor.role === 'admin' ? null : await findOwnedApplicationId(actor);
    if (actor.role !== 'admin' && !applicationId) return denied(404);
    const document = await prisma.recruitmentDocument.findUnique({
      where: { id },
      select: { id: true, applicationId: true, type: true, storagePath: true, size: true, mimeType: true },
    });
    if (!document || (actor.role !== 'admin' && document.applicationId !== applicationId)) return denied(404);
    const extension = EXTENSIONS[document.mimeType];
    if (typeof extension !== 'string' || !['CV', 'IDENTITY'].includes(document.type)) return denied(404);
    const events = await prisma.recruitmentEvent.findMany({
      where: documentEvidenceWhere(document.applicationId, document.id),
      select: DOCUMENT_EVIDENCE_SELECT, take: 2,
    });
    const digest = matchingDocumentDigest(document, events);
    if (!digest) return denied(409);
    const bytes = await readVerifiedDocumentBytes(document.storagePath, document.size, digest);
    if (!bytes) return denied(409);
    // Deliver precisely the validated snapshot; no redirect to Storage.
    const filename = document.type === 'CV' ? 'curriculum' : 'identificacion';
    return new Response(bytes, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': 'attachment; filename="' + filename + '.' + extension + '"',
      },
    });
  } catch {
    return denied(503);
  }
}
