import 'server-only';
import type { Prisma } from '@prisma/client';
import { authorizeQaRevisionActor } from './qa-revision-actor-authorization';

type Tx = Pick<Prisma.TransactionClient,'$queryRaw'>;
type ReceiptRow = {
  requestId:string; sessionId:string; originalQaId:number;
  revision:number; afterTotal:number; createdAt:Date;
};

/**
 * Experimental read-only recovery of a historical finalization receipt.
 * Caller must establish candidate/session scope independently on the server.
 * Only the original, currently entitled approver can retrieve it.
 * No public route, retry INSERT, or proof of current effective grade.
 */
export async function readFinalizedQaRevisionReceipt(
  tx:Tx,sessionId:string,candidateId:number,requestId:string,reviewedDigest:string,
) {
  const unavailable={recovered:false as const,reason:'receipt-unavailable' as const};
  if (!sessionId.trim() || !Number.isSafeInteger(candidateId) || candidateId<1 || candidateId>2147483647 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) ||
      !/^[0-9a-f]{64}$/i.test(reviewedDigest)) return unavailable;
  const actor=await authorizeQaRevisionActor(tx,'approve');
  if (!actor.authorized) return unavailable;
  const rows=await tx.$queryRaw<ReceiptRow[]>`
    SELECT request_id::text AS "requestId",session_id AS "sessionId",original_qa_id AS "originalQaId",
      revision,after_total AS "afterTotal",created_at AS "createdAt"
    FROM public.read_qa_revision_receipt(${requestId.toLowerCase()}::uuid,${sessionId},${candidateId}::integer,
      decode(${reviewedDigest.toLowerCase()},'hex'),${actor.actorId})
  `;
  if (rows.length!==1) return unavailable;
  const row=rows[0];
  if (row.requestId!==requestId.toLowerCase() || row.sessionId!==sessionId ||
      !Number.isSafeInteger(row.originalQaId) || row.originalQaId<1 ||
      !Number.isSafeInteger(row.revision) || row.revision<1 || row.revision>1000 ||
      !Number.isSafeInteger(row.afterTotal) || row.afterTotal<0 || row.afterTotal>10000 ||
      !(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime())) return unavailable;
  return {recovered:true as const,receipt:{
    requestId:row.requestId,sessionId:row.sessionId,originalQaId:row.originalQaId,
    revision:row.revision,totalScore:row.afterTotal/100,createdAt:row.createdAt.toISOString(),
  },activationAuthorized:false as const};
}
