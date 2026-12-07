import type { Prisma } from '@prisma/client';

export const GLOBAL_SEARCH_PAGE_SIZE=20;
export const GLOBAL_SEARCH_MAX_PAGE=100;
export type CandidateSearchRow={
  id:number;name:string;email:string;telefono:string|null;pais:string|null;applicationStatus:string|null;
};
export type CandidateSearchResult=
  |{ok:true;rows:CandidateSearchRow[];hasNext:boolean;page:number}
  |{ok:false;reason:'forbidden'|'invalid'|'unavailable'};

/** Explicit submission only. Bound query length, token count and offsets. */
export function parseCandidateSearch(input:unknown) {
  if(typeof input!=='object'||input===null||Array.isArray(input))return null;
  const record=input as Record<string,unknown>;
  if(Object.keys(record).length!==2||!Object.hasOwn(record,'query')||!Object.hasOwn(record,'page'))return null;
  const {query,page}=record;
  if(typeof query!=='string'||query.length>150||/[\u0000-\u001f\u007f]/.test(query)||
    typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>GLOBAL_SEARCH_MAX_PAGE)return null;
  const tokens=query.trim().split(/\s+/);
  if(tokens.length>5||tokens.some(token=>token.length<2)||tokens.join('').length<3)return null;
  return {tokens,page};
}

// Prisma's PostgreSQL contains filters use LIKE/ILIKE. Treat pattern
// metacharacters as literal data, not untrusted wildcard expressions.
export function escapeCandidateSearchLike(value:string) {
  return value.replace(/[\\%_]/g,'\\$&');
}
export function candidateSearchWhere(tokens:string[]):Prisma.RecruitmentCandidateWhereInput {
  return {AND:tokens.map(token=>{
    const contains=escapeCandidateSearchLike(token);
    return {OR:[
      {name:{contains,mode:'insensitive'}},
      {email:{contains,mode:'insensitive'}},
      {telefono:{contains,mode:'insensitive'}},
      {pais:{contains,mode:'insensitive'}},
    ]};
  })};
}

export function parseFocusedCandidate(value:unknown):number|null {
  if(typeof value!=='string'||!/^\d{1,10}$/.test(value))return null;
  const id=Number(value);
  return Number.isSafeInteger(id)&&id>=1&&id<=2147483647?id:null;
}
export function focusedCandidateHref(id:number) {
  return '/recruitment?candidate='+String(id);
}
