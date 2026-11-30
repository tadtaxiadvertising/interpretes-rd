import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const revisionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validVaultMasterKey(key: string | undefined): key is string {
  return typeof key === 'string' && /^[0-9a-f]{64}$/i.test(key);
}
export function validGroqCredential(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,512}$/.test(value);
}
function aad(revision:string) {
  return Buffer.from('ird-transcription-v1:groq:'+revision);
}
export function sealGroqCredential(secret:string, revision:string, master:string|undefined):string {
  if (!validVaultMasterKey(master) || !validGroqCredential(secret) || !revisionPattern.test(revision)) throw new Error('invalid_vault_input');
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(master,'hex'),iv);
  cipher.setAAD(aad(revision));
  const encrypted=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return ['v1',iv.toString('hex'),cipher.getAuthTag().toString('hex'),encrypted.toString('hex')].join(':');
}
export function openGroqCredential(sealed:string, revision:string, master:string|undefined):string|null {
  if (!validVaultMasterKey(master) || !revisionPattern.test(revision) || sealed.length>2048) return null;
  const [version,iv,tag,body,extra]=sealed.split(':');
  if(version!=='v1'||extra!==undefined||! /^[0-9a-f]{24}$/.test(iv??'')||! /^[0-9a-f]{32}$/.test(tag??'')||! /^(?:[0-9a-f]{2}){16,512}$/.test(body??'')) return null;
  try {
    const decipher=createDecipheriv('aes-256-gcm',Buffer.from(master,'hex'),Buffer.from(iv,'hex'));
    decipher.setAAD(aad(revision));
    decipher.setAuthTag(Buffer.from(tag,'hex'));
    const secret=Buffer.concat([decipher.update(Buffer.from(body,'hex')),decipher.final()]).toString('utf8');
    return validGroqCredential(secret)?secret:null;
  } catch { return null; }
}
