import 'server-only';
import { createHash } from 'node:crypto';
import { normalizeGroupCreationIdentity,type GroupCreationIdentity } from './group-creation-contract';
import { parseRoleplayReceiptRequest } from './creation-receipt';

/** Server-derived namespace. The private claim token itself never occurs in
 * a path or URL. This does not authorize writes or prove immutability. */
export function groupAudioBatchPath(identity:GroupCreationIdentity,claimToken:string):string{
  const normalized=normalizeGroupCreationIdentity(identity);
  parseRoleplayReceiptRequest({requestKey:claimToken});
  const hash=createHash('sha256').update(JSON.stringify({
    domain:'roleplay-group-private-audio-batch-v2',actor:normalized.actorUserId,key:normalized.requestKey,
    payloadHash:normalized.payloadHash,claimToken,
  })).digest('hex').slice(0,32);
  const uuid=hash.slice(0,8)+'-'+hash.slice(8,12)+'-'+hash.slice(12,16)+'-'+hash.slice(16,20)+'-'+hash.slice(20);
  return 'base/bulk-'+uuid;
}
