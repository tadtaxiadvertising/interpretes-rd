import { describe, expect, it } from 'vitest';
import { MAX_CUSTOM_ROLEPLAY_RECIPIENTS, parseCustomRoleplayRecipientIds, summarizeCustomRoleplayRecipients } from './custom-recipient-selection';

describe('explicit custom roleplay recipient selection',()=>{
  it('sorts explicit unique IDs without widening selection',()=>{
    expect(parseCustomRoleplayRecipientIds(['17','2','10'])).toEqual([2,10,17]);
    expect(parseCustomRoleplayRecipientIds(['2147483647'])).toEqual([2147483647]);
  });
  it.each([[],['0'],['-1'],['1.5'],['1e2'],['01'],[' 1'],['1,2'],['1','1'],['2147483648'],['9007199254740992'],[1],[null]].map(items=>({items})))('rejects malformed or missing selection $items',({items})=>{
    expect(parseCustomRoleplayRecipientIds(items)).toBeNull();
  });
  it('enforces the group size ceiling',()=>{
    const ids=Array.from({length:MAX_CUSTOM_ROLEPLAY_RECIPIENTS},(_,i)=>String(i+1));
    expect(parseCustomRoleplayRecipientIds(ids)).toHaveLength(MAX_CUSTOM_ROLEPLAY_RECIPIENTS);
    expect(parseCustomRoleplayRecipientIds([...ids,'999'])).toBeNull();
  });
  it('counts only requested recipients and does not expose unrelated records',()=>{
    expect(summarizeCustomRoleplayRecipients([2,10,17],[2,10,99],[10,10,99,null])).toEqual({
      requestedCount:3,activeCount:2,eligibleCount:1,skippedCount:1,unavailableCount:1,
      recipients:[{id:2,status:'eligible'},{id:10,status:'blocked'},{id:17,status:'unavailable'}],
    });
  });
});
