import type { Prisma } from '@prisma/client';
import { TERMINAL_STATUSES } from '@/services/recruitment/funnel';

export const DIRECTORY_VIEWS=[
  {key:'all',label:'Todos',heading:'Directorio de candidatos'},
  {key:'active',label:'En proceso',heading:'Candidaturas en proceso'},
  {key:'closed',label:'Cerradas',heading:'Expedientes cerrados'},
  {key:'untracked',label:'Sin postulación',heading:'Candidatos sin postulación registrada'},
] as const;
export type DirectoryView=typeof DIRECTORY_VIEWS[number]['key'];
export function parseDirectoryView(value:unknown):DirectoryView {
  return DIRECTORY_VIEWS.find(view=>view.key===value)?.key??'all';
}
export function candidateDirectoryWhere(view:DirectoryView):Prisma.RecruitmentCandidateWhereInput {
  switch(view){
    case 'active':return {applications:{some:{status:{notIn:[...TERMINAL_STATUSES]}}}};
    case 'closed':return {applications:{some:{status:{in:[...TERMINAL_STATUSES]}}}};
    case 'untracked':return {applications:{none:{}}};
    default:return {};
  }
}
/** Search only the displayed slice in the browser, never put candidate PII in URLs. */
export function normalizeDirectorySearch(value:string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('es').trim();
}
export function matchesDirectorySearch(text:string,query:string) {
  return normalizeDirectorySearch(query).split(/\s+/).filter(Boolean)
    .every(token=>normalizeDirectorySearch(text).includes(token));
}
