import { z } from 'zod';

const archiveProposalSchema=z.object({
  candidateId:z.number().int().min(1).max(2147483647),
  expectedVersion:z.number().int().min(0).max(2147483646),
  operation:z.enum(['archive','restore']),
  requestId:z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    .transform(value=>value.toLowerCase()),
  reason:z.string().max(1000).refine(value=>!value.includes('\u0000'))
    .transform(value=>value.trim()).pipe(z.string().min(10).max(1000)),
}).strict();

export type ArchiveProposal=z.infer<typeof archiveProposalSchema>;

/** Browser proposal only. Never accept actor, grant, timestamps or an
 * assertion of eligibility from an untrusted caller. */
export function parseArchiveProposal(input:unknown) {
  const result=archiveProposalSchema.safeParse(input);
  return result.success?{valid:true as const,proposal:result.data}:{valid:false as const,reason:'invalid-proposal' as const};
}
