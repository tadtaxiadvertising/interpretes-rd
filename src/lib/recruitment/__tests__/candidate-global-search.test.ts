import { describe,it,expect } from 'vitest';
import { parseCandidateSearch,escapeCandidateSearchLike,candidateSearchWhere,parseFocusedCandidate,focusedCandidateHref } from '../candidate-global-search';
describe('private global candidate search contract',()=>{
  it('accepts bounded terms without interpreting identifiers or patterns',()=>{
    expect(parseCandidateSearch({query:'  María Pérez  ',page:2})).toEqual({tokens:['María','Pérez'],page:2});
    expect(parseCandidateSearch({query:'candidate_1@example.test',page:100})).not.toBeNull();
    expect(escapeCandidateSearchLike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
    expect(candidateSearchWhere(['abc','a_b'])).toEqual({AND:['abc','a\\_b'].map(contains=>({OR:['name','email','telefono','pais'].map(field=>({[field]:{contains,mode:'insensitive'}}))}))});
  });
  it('rejects empty, oversized, malformed, coerced and excessive queries',()=>{
    for(const input of [null,[],{}, {query:'abc',page:'1'},{query:'abc',page:0},{query:'abc',page:101},{query:'abc',page:1.2},{query:'abc',page:Infinity},{query:'abc',page:1,actor:'fake'},{query:'ab',page:1},{query:'a bc',page:1},{query:'ab cd ef gh ij kl',page:1},{query:'x'.repeat(151),page:1},{query:'abc\u0000def',page:1}]){
      expect(parseCandidateSearch(input)).toBeNull();
    }
  });
  it('locates only a valid integer candidate identifier',()=>{
    for(const value of [null,undefined,3,'0','-1','1.2','1e3','2147483648',['1','2'],'abc',' 1'])expect(parseFocusedCandidate(value)).toBeNull();
    expect(parseFocusedCandidate('2147483647')).toBe(2147483647);
    expect(focusedCandidateHref(42)).toBe('/recruitment?candidate=42');
  });
});
