'use server';

import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { parseCandidateSearch,candidateSearchWhere,GLOBAL_SEARCH_PAGE_SIZE,type CandidateSearchResult } from '@/lib/recruitment/candidate-global-search';

/** Read-only search: every call authenticates independently of the layout.
 * Never echo the submitted term or log the caught error object.
 */
export async function searchCandidateDirectory(input:unknown):Promise<CandidateSearchResult>{
  try{
    const auth=await validateAction('admin');
    if('error' in auth||!auth.user.profileId||auth.user.role!=='admin')return {ok:false,reason:'forbidden'};
    const parsed=parseCandidateSearch(input);
    if(!parsed)return {ok:false,reason:'invalid'};
    return await prisma.$transaction(async tx=>{
      // Require the linked administrator profile, not an unrelated email.
      const profile=await tx.userProfile.findUnique({
        where:{id:auth.user.profileId!},select:{id:true,role:true},
      });
      if(!profile||profile.id!==auth.user.profileId||profile.role!=='admin')return {ok:false as const,reason:'forbidden' as const};
      // Bound database work even if the current schema lacks a search index.
      await tx.$executeRaw`SET LOCAL statement_timeout = '3000ms'`;
      const rows=await tx.recruitmentCandidate.findMany({
        where:candidateSearchWhere(parsed.tokens),
        orderBy:[{createdAt:'desc'},{id:'desc'}],
        skip:(parsed.page-1)*GLOBAL_SEARCH_PAGE_SIZE,take:GLOBAL_SEARCH_PAGE_SIZE+1,
        select:{id:true,name:true,email:true,telefono:true,pais:true,
          applications:{select:{status:true},take:1,orderBy:{createdAt:'desc'}}},
      });
      return {ok:true as const,page:parsed.page,hasNext:rows.length>GLOBAL_SEARCH_PAGE_SIZE,
        rows:rows.slice(0,GLOBAL_SEARCH_PAGE_SIZE).map(({applications,id,name,email,telefono,pais})=>({
          id,name,email,telefono,pais,applicationStatus:applications[0]?.status??null,
        }))};
    },{isolationLevel:'ReadCommitted',timeout:5000});
  }catch(error){
    console.error('[recruitment] Candidate directory search failed:',safeServerErrorCategory(error));
    return {ok:false,reason:'unavailable'};
  }
}
