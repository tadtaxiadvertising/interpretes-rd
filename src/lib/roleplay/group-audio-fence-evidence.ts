import 'server-only';
import type { Prisma } from '@prisma/client';
import type { GroupCreationIdentity } from './group-creation-contract';

type ExpectedAudio={path:string;mime:string;sizeBytes:number;sha256:string};
type FenceRow=ExpectedAudio&{order:number;payloadHash:string};

/** Check the complete persisted write-fence set, not merely the existence of
 * an object or one matching slot. The caller must verify the exact pending
 * claim/token separately; the publisher does so under its claim row lock.
 * A fence is a write authorization, not evidence of Storage bytes. */
export async function hasExactGroupAudioFences(
  db:Pick<Prisma.TransactionClient,'$queryRaw'>,
  identity:GroupCreationIdentity,objects:readonly ExpectedAudio[],
):Promise<boolean>{
  if(!Array.isArray(objects)||objects.length!==identity.scenarioCount||
    objects.length<1||objects.length>25) return false;
  const rows=await db.$queryRaw<FenceRow[]>`
    SELECT slot_order AS "order",object_path AS path,mime,size_bytes AS "sizeBytes",
      sha256,payload_hash AS "payloadHash"
    FROM public.roleplay_group_audio_write_claims
    WHERE actor_user_id=${identity.actorUserId} AND request_key=${identity.requestKey}::uuid
    ORDER BY slot_order
    LIMIT 26
  `;
  if(rows.length!==objects.length) return false;
  return rows.every((row,i)=>{
    const item=objects[i];
    return Boolean(row&&item&&row.order===i&&row.payloadHash===identity.payloadHash&&
      row.path===item.path&&row.mime===item.mime&&row.sizeBytes===item.sizeBytes&&row.sha256===item.sha256);
  });
}
