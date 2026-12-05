import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { authorizeQaRevisionActor } from './qa-revision-actor-authorization';

const mocks=vi.hoisted(()=>({requireRole:vi.fn()}));
vi.mock('@/lib/auth-rbac',()=>({requireRole:mocks.requireRole}));

const actor={id:'admin-immutable-id',role:'ADMIN'};
function fixture(rows:unknown=[{actorId:actor.id,duty:'request'}]){
  const query=vi.fn().mockResolvedValue(rows);
  const tx={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  return {query,authorize:(duty:'request'|'approve'='request')=>authorizeQaRevisionActor(tx,duty)};
}
describe('experimental dedicated QA actor authorization',()=>{
  beforeEach(()=>{
    mocks.requireRole.mockReset();
    mocks.requireRole.mockResolvedValue(actor);
  });
  it('uses authenticated immutable ID, live role and explicit request entitlement',async()=>{
    const f=fixture();
    expect(await f.authorize()).toEqual({authorized:true,actorId:actor.id,duty:'request',activationAuthorized:false});
    expect(mocks.requireRole).toHaveBeenCalledWith('ADMIN');
    const [sql,...params]=f.query.mock.calls[0];
    expect(params).toEqual([actor.id,'request']);
    expect(sql.join('')).toContain("u.role::text='ADMIN'");
    expect(sql.join('')).toContain("NOT pg_catalog.row_security_active('public.rbac_users'::regclass)");
    expect(sql.join('')).toContain("NOT pg_catalog.row_security_active('public.roleplay_qa_actor_permissions'::regclass)");
  });
  it('does not infer an approval entitlement from a request entitlement',async()=>{
    expect(await fixture().authorize('approve')).toMatchObject({authorized:false});
    expect(await fixture([{actorId:actor.id,duty:'approve'}]).authorize('approve'))
      .toEqual({authorized:true,actorId:actor.id,duty:'approve',activationAuthorized:false});
  });
  it.each([{rows:[]},{rows:[{actorId:'other',duty:'request'}]},{rows:[{actorId:actor.id,duty:'other'}]},
    {rows:[{actorId:actor.id,duty:'request'},{actorId:actor.id,duty:'request'}]}])(
    'rejects absent, mismatched and ambiguous grants %#',async({rows})=>{
      expect(await fixture(rows).authorize()).toMatchObject({authorized:false});
    },
  );
  it.each([{id:''},{id:' admin '},{id:'x'.repeat(257)},{role:'HOLDER'},{role:'INTERPRETER'}])(
    'rejects invalid or nonadministrative live actor %j',async patch=>{
      mocks.requireRole.mockResolvedValueOnce({...actor,...patch});
      const f=fixture();
      expect(await f.authorize()).toMatchObject({authorized:false});
      expect(f.query).not.toHaveBeenCalled();
    },
  );
  it('rejects invalid duty without authentication or SQL',async()=>{
    const f=fixture();
    expect(await f.authorize('invalid' as 'request')).toMatchObject({authorized:false});
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  });
  it('propagates auth failures before SQL and database failures without fallback',async()=>{
    const f=fixture();
    mocks.requireRole.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(f.authorize()).rejects.toThrow('Unauthorized');
    expect(f.query).not.toHaveBeenCalled();
    f.query.mockRejectedValueOnce(new Error('registry unavailable'));
    await expect(f.authorize()).rejects.toThrow('registry unavailable');
  });
});
