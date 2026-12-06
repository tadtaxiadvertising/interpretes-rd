import { describe, expect, it } from 'vitest';
import { parseQaCorrectionRequestInput } from './qa-revision-request-input';

const proposal={
  expectedSessionId:'session-a',expectedQaScoreId:7,expectedRevision:0,
  requestId:'ABCDEF00-0000-0000-0000-000000000001',
  dimensions:{protocol:9,interpretation:8.25,language:9,service:9,technical:9},
  criticalError:false,reason:'  Synthetic correction reason  ',
};
describe('strict correction request input',()=>{
  it('canonicalizes only the UUID and surrounding reason whitespace',()=>{
    expect(parseQaCorrectionRequestInput(proposal)).toEqual({valid:true,proposal:{
      ...proposal,requestId:proposal.requestId.toLowerCase(),reason:proposal.reason.trim(),
    }});
  });
  it.each([null,undefined,[],true,'request',{}, {...proposal,requestedBy:'admin'},
    {...proposal,approvedBy:'admin'},{...proposal,grantId:1},{...proposal,expectedSessionId:' session-a'},
    {...proposal,expectedQaScoreId:'7'},{...proposal,expectedQaScoreId:2147483648},
    {...proposal,expectedRevision:1000},{...proposal,expectedRevision:-1},
    {...proposal,expectedRevision:0.5},{...proposal,requestId:'invalid'},
    {...proposal,criticalError:'false'},{...proposal,reason:'short'},
    {...proposal,reason:'x'.repeat(1001)},{...proposal,reason:'Synthetic\u0000 correction'},
    {...proposal,dimensions:null},{...proposal,dimensions:{...proposal.dimensions,extra:9}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:'9'}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:9.001}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:NaN}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:Infinity}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:11}},
    {...proposal,dimensions:{...proposal.dimensions,protocol:-1}},
  ].map(input=>({input})))('denies malformed or excess input %#',({input})=>{
    expect(parseQaCorrectionRequestInput(input)).toEqual({valid:false,reason:'invalid-proposal'});
  });
});
