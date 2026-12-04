/** Read-side compatibility boundary for persisted response object keys.
 * Modern recordings are session/scenario scoped; older recordings have a
 * session-only key. Never accept another bucket, base audio, traversal,
 * URL, query string, encoded separator or another session/scenario.
 * This is not proof of existence or ownership of legacy flat recordings. */
export function isScopedResponsePlaybackPath(path:unknown,sessionId:string,scenarioId:string):path is string{
  if(typeof path!=='string'||path.length>1024) return false;
  const parts=path.split('/');
  if(parts.length!==3&&parts.length!==4) return false;
  if(parts[0]!=='responses'||parts[1]!==sessionId||
    (parts.length===4&&parts[2]!==scenarioId)) return false;
  if(parts.some(part=>!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part)||/[\r\n]/.test(part))) return false;
  return /\.(webm|mp4|ogg|mp3|wav|m4a)$/i.test(parts[parts.length-1]);
}
