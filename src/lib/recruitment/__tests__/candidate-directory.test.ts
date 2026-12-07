import { describe,it,expect } from 'vitest';
import { candidateDirectoryWhere,parseDirectoryView,matchesDirectorySearch } from '@/lib/recruitment/candidate-directory';
import { TERMINAL_STATUSES } from '@/services/recruitment/funnel';

describe('recruitment directory read-only views',()=>{
  it('defaults invalid, missing and repeated view parameters to all',()=>{
    for(const value of [undefined,null,'ARCHIVED','__proto__',['closed','active'],7]) expect(parseDirectoryView(value)).toBe('all');
    for(const value of ['all','active','closed','untracked']) expect(parseDirectoryView(value)).toBe(value);
  });
  it('uses existing terminal states without changing their meaning',()=>{
    expect(TERMINAL_STATUSES).toEqual(['HIRED','REJECTED','WITHDRAWN','EXPIRED']);
    expect(candidateDirectoryWhere('all')).toEqual({});
    expect(candidateDirectoryWhere('active')).toEqual({applications:{some:{status:{notIn:[...TERMINAL_STATUSES]}}}});
    expect(candidateDirectoryWhere('closed')).toEqual({applications:{some:{status:{in:[...TERMINAL_STATUSES]}}}});
    expect(candidateDirectoryWhere('untracked')).toEqual({applications:{none:{}}});
  });
  it('searches names, contacts and labels locally, ignoring accents and case',()=>{
    const text='María Pérez candidate@example.test 8095550000 República Dominicana Roleplay pendiente';
    for(const query of ['MARIA perez','péRez maria','example.test','809555','republica pendiente','  ']) expect(matchesDirectorySearch(text,query)).toBe(true);
    expect(matchesDirectorySearch(text,'Maria contratado')).toBe(false);
  });
});
