import {describe,it,expect,vi} from 'vitest';
import type {Prisma} from '@prisma/client';
import {inspectLegacyRetryBoundary} from './legacy-retry-boundary';

const legacy={status:'EVALUATED',groupActor:null,groupKey:null,groupActorColumn:false,groupKeyColumn:false,
  sequentialColumn:false,registryPresent:false,openingRequired:null};
function fixture(row:unknown=legacy){
  const query=vi.fn().mockResolvedValueOnce([row]);
  const tx={$queryRaw:query} as unknown as Pick<Prisma.TransactionClient,'$queryRaw'>;
  const run=(refs:readonly string[]=[],enabled=false)=>inspectLegacyRetryBoundary(tx,'s1',7,'EVALUATED',refs,enabled);
  return {query,run};
}
describe('legacy retry compatibility boundary',()=>{
  it('accepts a genuine legacy row without staged schema and locks the exact owner',async()=>{
    const f=fixture();
    expect(await f.run()).toEqual({allowed:true,requiresOpening:false});
    expect(f.query.mock.calls[0].slice(1)).toEqual(['s1',7]);
    expect(f.query.mock.calls[0][0].join('')).toContain('FOR UPDATE OF s');
  });
  it('rejects a group marker before reading the database',async()=>{
    const f=fixture();
    expect(await f.run(['private-base/bulk-malformed'])).toEqual({allowed:false});
    expect(f.query).not.toHaveBeenCalled();
  });
  it.each([
    {...legacy,status:'PASSED'},
    {...legacy,groupActorColumn:true},
    {...legacy,groupActorColumn:true,groupKeyColumn:true,groupActor:'admin',groupKey:'request'},
    {...legacy,sequentialColumn:true},
    {...legacy,registryPresent:true},
    {...legacy,openingRequired:'unexpected'},
    {...legacy,openingRequired:'true'},
  ])('rejects stale or incomplete provenance: %j',async row=>{
    expect(await fixture(row).run()).toEqual({allowed:false});
  });
  it('rejects missing session and query failures',async()=>{
    const f=fixture();f.query.mockReset().mockResolvedValue([]);
    expect(await f.run()).toEqual({allowed:false});
    f.query.mockRejectedValueOnce(new Error('schema unavailable'));
    await expect(f.run()).rejects.toThrow();
  });
  it('checks actual assignment rows when the registry exists',async()=>{
    const row={...legacy,sequentialColumn:true,registryPresent:true};
    const linked=fixture(row);linked.query.mockResolvedValueOnce([{linked:1}]);
    expect(await linked.run()).toEqual({allowed:false});
    const unlinked=fixture(row);unlinked.query.mockResolvedValueOnce([]);
    expect(await unlinked.run()).toEqual({allowed:true,requiresOpening:false});
  });
  it('preserves required opening only when configured and rejects missing opening schema when enabled',async()=>{
    expect(await fixture({...legacy,openingRequired:'true'}).run([],true)).toEqual({allowed:true,requiresOpening:true});
    expect(await fixture().run([],true)).toEqual({allowed:false});
    expect(await fixture({...legacy,openingRequired:'false'}).run([],true)).toEqual({allowed:true,requiresOpening:false});
  });
});
