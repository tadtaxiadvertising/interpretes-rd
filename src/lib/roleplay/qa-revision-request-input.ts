import { z } from 'zod';
import { roleplayDimensionCents } from './decimal-scoring';

// No coercion: a string, extra precision, NaN or an out-of-range score is
// not the same input the reviewer inspected. Do not silently round.
const dimension=z.number().refine(value=>{
  try { roleplayDimensionCents(value); return true; } catch { return false; }
},'Invalid dimension score');
const canonicalId=z.string().min(1).max(256).refine(value=>value===value.trim()&&!value.includes('\u0000'));
const proposalSchema=z.object({
  expectedSessionId:canonicalId,
  expectedQaScoreId:z.number().int().min(1).max(2147483647),
  expectedRevision:z.number().int().min(0).max(999),
  requestId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform(value=>value.toLowerCase()),
  dimensions:z.object({
    protocol:dimension,interpretation:dimension,language:dimension,service:dimension,technical:dimension,
  }).strict(),
  criticalError:z.boolean(),
  reason:z.string().max(1000).refine(value=>!value.includes('\u0000')).transform(value=>value.trim()).pipe(z.string().min(10).max(1000)),
}).strict();

/** Future write boundary. The browser may propose only these fields.
 * Authentication, candidate scope, effective score, grant IDs, digest,
 * lifetime, approval and persistence must be derived independently.
 * This parser grants no permission and performs no database writes.
 */
export function parseQaCorrectionRequestInput(input:unknown) {
  const result=proposalSchema.safeParse(input);
  return result.success
    ? {valid:true as const,proposal:result.data}
    : {valid:false as const,reason:'invalid-proposal' as const};
}
