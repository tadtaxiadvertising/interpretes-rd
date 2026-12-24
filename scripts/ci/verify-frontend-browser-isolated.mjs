// Runs only inside the disposable browser container, after the joint smoke.
// Real Chromium, real compiled frontend, real Auth.js credentials provider.
// Supabase Auth is represented only by a fail-closed local HTTP fixture.
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

assert.equal(process.env.CI,'true');
assert.equal(process.env.CI_PRIVATE_BROWSER,'true');
assert.ok(process.getuid()>0);
assert.ok(Object.values(networkInterfaces()).flat().every(x=>x.internal));
const origin='http://127.0.0.1:18081';
const origins=new Set([origin,'http://localhost:18081']);
const email='ci-browser@example.test';
const candidateEmail='ci-browser-candidate@example.test';
const adminEmail='ci-browser-admin@example.test';
const qaEmail='ci-browser-qa@example.test';
const qaId='ci-browser-qa-user';
const qaOtherEmail='ci-browser-qa-other@example.test';
const qaOtherId='ci-browser-qa-other-user';
const ownToken='ci-browser-own-roleplay-token';
const foreignToken='ci-browser-foreign-roleplay-token';
const ownSession='ci-browser-roleplay-own';
const foreignSession='ci-browser-roleplay-foreign';
const lowSession='ci-browser-roleplay-low-score';
const criticalSession='ci-browser-roleplay-critical';
// A fictitious non-Storage path at the exact HTTPS origin allowed by
// the compiled media-src policy. Chromium fulfils it entirely in-process.
// Never forward this request or any other request to that origin.
const ownAudio='https://kzbkygppplknynrwmtmf.supabase.co/__ci_synthetic__/base.wav';
function toneWav(seconds,frequency){
  const rate=48000,samples=rate*seconds,bytes=samples*2;
  const wav=Buffer.alloc(44+bytes);
  wav.write('RIFF',0);wav.writeUInt32LE(36+bytes,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(bytes,40);
  for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(4000*Math.sin(2*Math.PI*frequency*i/rate)),44+i*2);
  return wav;
}
const baseAudio=toneWav(2,440);
let baseReads=0;
const password='Synthetic-Auth-Compatibility-2026!';
const anon='ci-synthetic-anon-key';
const service='ci-synthetic-browser-service-key';
let signIns=0,adminReads=0,unexpected=0;
const objectPattern=/^responses\/ci-browser-roleplay-own\/ci-browser-scenario-own\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webm$/;
const uploadToken='ci-synthetic-one-object-upload';
const playbackToken='ci-synthetic-one-object-playback';
let authorizedPath,storedBytes,uploadSigns=0,uploads=0,infos=0,confirmationSigns=0,readSigns=0;
let lostUploadReplies=0;
let openingPath, openingBytes, openingSigns=0, openingUploads=0, openingReadSigns=0, openingReads=0, openingBucketChecks=0;
let infoMode='absent', rejectedInfos=0, rejectionReady=0, rejectionReleased=0;
const workerKey='ci-synthetic-browser-worker-key';
let conversionReady=false,committed=false,processedPath,processedBytes,workerReads=0,workerWrites=0,mp3Signs=0,mp3Reads=0;
let assessmentReady=false,assessmentReleased=false,submissionReady=false,submissionReleased=false,adminSigns=0;
let loseConfirmationResponse=false, lostConfirmationResponses=0;
let confirmationActionId, confirmationRequests=0;
let qaReady=0,qaReleased=0,qaOpeningSigns=0,qaOpeningReads=0,qaMp3Signs=0;
let qaStage='not-started', qaActionId, qaRequests=0, qaReplies=0;
let qaNativeSubmits=0;
const qaRaceRequests=[];
let qaRaceReleased=false;
const qaStatuses=[],qaOutcomes=[];
let qaAuxiliaryRequests=0;
const qaDimensions={protocolScore:8,interpretationScore:9,languageScore:9,serviceScore:10,technicalScore:8};
const expectedQaFields={sessionId:ownSession,
  ...Object.fromEntries(Object.entries(qaDimensions).map(([key,value])=>[key,String(value)])),
  comments:'CI synthetic QA: independent clinical review.',
  opening_notes:'CI synthetic QA: independent opening review.',
  opening_englishIntro:'yes',opening_spanishIntro:'no',opening_professionalRole:'yes',
  opening_consecutiveGuidance:'yes',opening_clarity:'yes'};
// Resolve the actual action emitted by the compiled, server-rendered form.
// React can emit a direct reference or a bound reference for useActionState.
// Never infer the action identity from unrelated POST requests on the page.
function resolveQaActionReference(entries){
  if(!Array.isArray(entries)||entries.length>64)return null;
  const markers=entries.filter(([name])=>name.startsWith('$ACTION_ID_')||name.startsWith('$ACTION_REF_'));
  if(markers.length!==1)return null;
  const marker=markers[0][0];
  let id;
  if(marker.startsWith('$ACTION_ID_')){
    id=marker.slice('$ACTION_ID_'.length);
  }else{
    const prefix=marker.slice('$ACTION_REF_'.length);
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(prefix))return null;
    const roots=entries.filter(([name])=>name==='$ACTION_'+prefix+':0');
    if(roots.length!==1||typeof roots[0][1]!=='string'||roots[0][1].length>8192)return null;
    try{
      const root=JSON.parse(roots[0][1]);
      if(!root||typeof root!=='object'||Array.isArray(root))return null;
      id=root.id;
    }catch{return null;}
  }
  return typeof id==='string'&&/^[a-f0-9]{40,64}$/i.test(id)?id:null;
}
function classifyQaReply(body){
  // Flight action results are JSON records. Do not classify arbitrary page
  // text as an action result or expose raw RSC payloads in CI logs.
  const outcomes=new Set();
  for(const line of body.split('\n')){
    const match=/^[a-f0-9]+:(\{.*\})$/i.exec(line.trim());
    if(!match)continue;
    let value;
    try{value=JSON.parse(match[1]);}catch{continue;}
    if(value.success===false&&typeof value.error==='string'){
      if(value.code==='INVALID_STATE'&&value.error==='Completa los cinco criterios de apertura bilingüe.')outcomes.add('rubric-rejected');
      else if(value.code==='VALIDATION_ERROR')outcomes.add('validation-error');
      else if(value.code==='UNAUTHORIZED'||value.code==='FORBIDDEN')outcomes.add('authorization-error');
      else if(value.code==='CONFLICT')outcomes.add('conflict');
      else if(value.code==='INTERNAL_ERROR'&&value.error==='No fue posible evaluar el roleplay. Inténtalo nuevamente.')outcomes.add('evaluation-write-failed');
      else outcomes.add('other-rejection');
    }else if(value.success===true&&value.data&&Number.isInteger(value.data.qaScoreId)&&typeof value.data.totalScore==='number'){
      outcomes.add(value.data.totalScore===86.5?'expected-score':value.data.totalScore===50?'low-score':value.data.totalScore===0?'critical-score':'other-score');
    }
  }
  return outcomes.size===1?[...outcomes][0]:outcomes.size?'ambiguous':'unclassified';
}
function markQa(stage){qaStage=stage;console.log('CI administrative QA stage: '+stage);}
// Browser exceptions remain fatal. Log only stable classifications, not
// error messages, stacks, URLs, action payloads or account identifiers.
function classifyPageError(error){
  const message=typeof error?.message==='string'?error.message.slice(0,8192):'';
  const react=/Minified React error #([0-9]{1,4})(?:;|\b)/.exec(message);
  if(react)return 'react-'+react[1];
  if(/hydration failed|hydration mismatch|hydrated but|server rendered html/i.test(message))return 'hydration';
  if(/failed to find server action|unrecognizedactionerror|server action.*not found/i.test(message))return 'action-reference';
  if(/failed to fetch|networkerror|network request failed|load failed/i.test(message))return 'network';
  if(/play\(\) request was interrupted|media.*aborted|playback.*aborted/i.test(message))return 'media-interrupted';
  if(/cannot read properties of (?:undefined|null)/i.test(message))return 'null-property';
  if(/is not a function/i.test(message))return 'not-a-function';
  if(/is not defined/i.test(message))return 'undefined-reference';
  if(/maximum update depth exceeded/i.test(message))return 'update-depth';
  const allowed=['Error','TypeError','ReferenceError','RangeError','SyntaxError','AbortError','NotAllowedError','NotSupportedError','DOMException'];
  return allowed.includes(error?.name)?error.name:'other';
}

// Extract only the known React mismatch kind and bounded build-local
// chunk positions. Never log raw messages, stacks, URLs or decoded diffs.
function hydrationEvidence(error){
  const message=typeof error?.message==='string'?error.message.slice(0,8192):'';
  const match=/https:\/\/react\.dev\/errors\/418\?(?:[^\s&]*&)*?args(?:\[\]|%5[Bb]%5[Dd])=(HTML|text)(?=&|\s|$)/.exec(message);
  const mismatch=match?match[1].toLowerCase():'unknown';
  const stack=typeof error?.stack==='string'?error.stack.slice(0,16384):'';
  const frames=[];
  for(const frame of stack.matchAll(/\/_next\/static\/chunks\/([A-Za-z0-9_.-]{1,128}\.js):([0-9]{1,8}):([0-9]{1,8})\b/g)){
    const location={chunk:frame[1],line:Number(frame[2]),column:Number(frame[3])};
    if(!frames.some(previous=>JSON.stringify(previous)===JSON.stringify(location)))frames.push(location);
    if(frames.length===3)break;
  }
  return {mismatch,frames};
}

// Build-local diagnostic only. These positions were identical in the
// failing CI runs 49066065530, 49071499669 and 49072697586. Never infer
// hydration success from a breakpoint that is absent or not reached.
const hydrationChunk='4bd1b696-100b9d70ed4e49c1.js';
const hydrationColumn=35061; // CDP is zero-based; stack column is 35062.
function describeHydrationFiber(){
  const own=(value,key)=>{
    if(value===null||typeof value!=='object')return undefined;
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    return descriptor&&Object.prototype.hasOwnProperty.call(descriptor,'value')?descriptor.value:undefined;
  };
  const hostTags=new Set(['html','head','body','main','aside','nav','header','footer','section','article','div','span','p','a','button','input','form','fieldset','legend','label','textarea','ol','ul','li','h1','h2','h3','h4','audio','video','svg','path','img','script','link','meta','style','table','tbody','tr','td','th']);
  const markers=new Set(['mobile-more-panel','user-account-menu','opening-review-heading','criticalError','studio-source','studio-export']);
  const roles=new Set(['alert','status','region','group','progressbar','dialog','navigation']);
  const knownComponents=new Set(['DashboardShell','Sidebar','Navbar','MobileBottomNav','NotificationBell','ThemeSwitcher','RoleplayEvaluationClient','RoleplayOpeningReview','PlatformToaster','VersionGuard']);
  const seen=new Set(),chain=[];
  const visit=(fiber,depth)=>{
    if(depth>=14)return;
    const tag=own(fiber,'tag'),parent=own(fiber,'return');
    if(!Number.isInteger(tag)||tag<0||tag>31||parent===undefined||seen.has(fiber))return;
    seen.add(fiber);
    const type=own(fiber,'type'),props=own(fiber,'pendingProps');
    const component=typeof type==='function'?Object.getOwnPropertyDescriptor(type,'name')?.value:undefined;
    const id=own(props,'id'),role=own(props,'role');
    chain.push({tag,host:typeof type==='string'&&hostTags.has(type)?type:null,
      component:knownComponents.has(component)?component:null,
      marker:markers.has(id)?id:null,role:roles.has(role)?role:null});
    if(parent!==null)visit(parent,depth+1);
  };
  visit(this,0);
  return chain.length>=2?chain:null;
}
async function attachHydrationFiberProbe(context,page,actor){
  // The protocol breakpoint is observational and only used in this
  // isolated synthetic browser. It is not a production dependency.
  const cdp=await context.newCDPSession(page);
  let breakpointId, hits=0, active=true, pending=Promise.resolve();
  const pauseHandler=event=>{
    // Do not stop other debugger pauses or collect arbitrary execution data.
    if(!breakpointId||!event.hitBreakpoints?.includes(breakpointId))return;
    pending=(async()=>{
      try{
        hits++;
        if(hits<=3){
          const frame=event.callFrames?.[0];
          const local=frame?.scopeChain?.find(scope=>scope.type==='local');
          const chains=[];
          if(local?.object?.objectId){
            const properties=await cdp.send('Runtime.getProperties',{objectId:local.object.objectId,ownProperties:true});
            for(const prop of properties.result.filter(p=>p.value?.type==='object'&&p.value.objectId).slice(0,12)){
              const value=await cdp.send('Runtime.callFunctionOn',{
                objectId:prop.value.objectId,functionDeclaration:describeHydrationFiber.toString(),
                returnByValue:true,silent:true,objectGroup:'ci-hydration-fiber',
              });
              const chain=value.result?.value;
              if(Array.isArray(chain)&&chain.length>=2&&chain.length<=14&&
                  !chains.some(previous=>JSON.stringify(previous)===JSON.stringify(chain)))chains.push(chain);
              if(chains.length===3)break;
            }
          }
          console.log('CI hydration fiber evidence: '+JSON.stringify({actor,stage:qaStage,hit:hits,chains}));
        }
      }catch{
        console.log('CI hydration fiber evidence unavailable: '+actor);
      }finally{
        // The underlying React throw must continue; never swallow it.
        try{await cdp.send('Runtime.releaseObjectGroup',{objectGroup:'ci-hydration-fiber'});}catch{}
        if(hits>=3&&breakpointId){
          try{await cdp.send('Debugger.removeBreakpoint',{breakpointId});}catch{}
          breakpointId=undefined;
        }
        try{await cdp.send('Debugger.resume');}catch{}
      }
    })();
  };
  cdp.on('Debugger.paused',pauseHandler);
  try{
    await cdp.send('Debugger.enable');
    const result=await cdp.send('Debugger.setBreakpointByUrl',{
      lineNumber:0,columnNumber:hydrationColumn,
      urlRegex:'/_next/static/chunks/'+hydrationChunk.replace(/\./g,'\\.')+'$',
    });
    breakpointId=result.breakpointId;
    console.log('CI hydration fiber probe armed: '+actor);
  }catch{
    // Diagnostic capability is supplemental; pageerror remains fatal.
    active=false;
    cdp.off('Debugger.paused',pauseHandler);
    await cdp.detach().catch(()=>{});
    console.log('CI hydration fiber probe unavailable: '+actor);
  }
  return async()=>{
    if(!active)return;
    active=false;
    await pending;
    if(breakpointId)await cdp.send('Debugger.removeBreakpoint',{breakpointId}).catch(()=>{});
    cdp.off('Debugger.paused',pauseHandler);
    await cdp.detach().catch(()=>{});
    console.log('CI hydration fiber probe closed: '+actor+' hits='+hits);
  };
}

function requireWorker(req){
  assert.equal(req.headers.apikey,workerKey);
  assert.equal(req.headers.authorization,'Bearer '+workerKey);
}
function validProcessedPath(path){
  return typeof authorizedPath==='string'&&path.startsWith(authorizedPath.slice(0,-5)+'.')&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.mp3$/.test(path.slice(authorizedPath.length-4));
}
async function bodyBytes(req,limit){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;assert.ok(size<=limit);chunks.push(chunk);}
  return Buffer.concat(chunks);
}
function requireService(req){
  assert.equal(req.headers.apikey,service);
  assert.equal(req.headers.authorization,'Bearer '+service);
}
async function forwardFrontend(req,res){
  // Fixed private upstream. No proxying to a destination supplied by a client.
  const headers={...req.headers,host:'127.0.0.1:18081',
    'x-forwarded-host':'127.0.0.1:18081','x-forwarded-port':'18081',
    'x-forwarded-proto':'http','x-forwarded-for':'127.0.0.1'};
  delete headers.connection;
  // Fault injection only for the one candidate confirmation Server Action:
  // allow it to finish on the real frontend, then discard its response.
  const firstLoss=loseConfirmationResponse&&req.method==='POST'&&
    typeof req.headers['next-action']==='string'&&req.url==='/roleplays/'+ownSession&&
    uploads===1&&infos===0&&rejectedInfos===2&&rejectionReleased===2&&confirmationSigns===0;
  const secondLoss=lostConfirmationResponses===1&&confirmationRequests===1&&
    req.method==='POST'&&req.url==='/roleplays/'+ownSession&&req.headers['next-action']===confirmationActionId;
  const lose=firstLoss||secondLoss;
  if(firstLoss){
    loseConfirmationResponse=false;
    confirmationActionId=req.headers['next-action'];
  }
  if(confirmationActionId&&req.method==='POST'&&req.url==='/roleplays/'+ownSession&&
      req.headers['next-action']===confirmationActionId)confirmationRequests++;
  const adminAction=qaReleased>=1&&req.method==='POST'&&
    [ownSession,lowSession,criticalSession].some(id=>req.url==='/admin/roleplays/'+id)&&typeof req.headers['next-action']==='string';
  const qaAction=adminAction&&qaActionId!==undefined&&req.headers['next-action']===qaActionId;
  if(adminAction&&!qaAction){
    qaAuxiliaryRequests++;
    console.log('CI administrative QA proxy: auxiliary action excluded');
  }
  let ordinal=0;
  if(qaAction){
    assert.equal(qaReleased,qaRequests===0?1:qaRequests===1?2:qaRequests<4?3:4);
    assert.ok(qaRequests===0?qaStage==='submit-incomplete-form':qaRequests===1?
      qaStage==='submit-faulted-form':qaRequests<4?['submit-concurrent-forms','await-concurrent-replies'].includes(qaStage):
      qaStage===(qaRequests===4?'submit-low-score':'submit-critical-score'));
    ordinal=++qaRequests;
    assert.ok(qaRequests<=6);
    assert.equal(req.url,'/admin/roleplays/'+(ordinal<=4?ownSession:ordinal===5?lowSession:criticalSession));
    // The exact action reference is authoritative for correlation. The
    // native form values and the returned result/SQL state are checked
    // separately; do not depend on undocumented multipart field prefixes.
    headers['accept-encoding']='identity';
    console.log('CI administrative QA proxy: matched compiled form action '+qaRequests);
  }
  // For the two valid requests, hold the bounded bodies at the fixture
  // until both independent browser sessions have submitted. No production
  // lock, transaction or action behavior is altered.
  let raceBody;
  if(qaAction&&ordinal>=3&&ordinal<=4){
    raceBody=await bodyBytes(req,64*1024);
    qaRaceRequests.push(ordinal);
    if(qaRaceRequests.length===2)qaRaceReleased=true;
    const deadline=Date.now()+10000;
    while(!qaRaceReleased&&Date.now()<deadline)await delay(20);
    assert.equal(qaRaceReleased,true,'Both independent QA requests must reach the proxy');
    delete headers['transfer-encoding'];
    headers['content-length']=String(raceBody.length);
  }
  const upstream=httpRequest({hostname:'127.0.0.1',port:3000,path:req.url,method:req.method,headers},
    response=>{
      if(qaAction){
        qaStatuses[ordinal-1]=response.statusCode;
        console.log('CI administrative QA proxy: response headers '+ordinal+' status '+response.statusCode);
        const chunks=[];
        let size=0,overflow=false;
        response.on('data',chunk=>{
          size+=chunk.length;
          if(size>2*1024*1024){overflow=true;chunks.length=0;}
          if(!overflow)chunks.push(chunk);
        });
        response.once('end',()=>{
          const encoding=response.headers['content-encoding'];
          qaOutcomes[ordinal-1]=overflow?'too-large':
            encoding&&encoding!=='identity'?'unsupported-encoding':classifyQaReply(Buffer.concat(chunks).toString('utf8'));
          chunks.length=0;
          qaReplies++;
          console.log('CI administrative QA proxy: response complete '+ordinal+' result '+qaOutcomes[ordinal-1]);
        });
      }
      if(lose){
        response.once('end',()=>{
          if(response.statusCode!==200||infos!==1||confirmationSigns!==1){
            unexpected++;
            res.writeHead(502,{'content-type':'text/plain'}).end('Synthetic upstream failure');
            return;
          }
          lostConfirmationResponses++;
          res.writeHead(502,{'content-type':'text/plain','cache-control':'no-store','x-ci-lost-confirmation':'1'})
            .end('Synthetic confirmation response unavailable');
        });
        response.once('error',()=>{unexpected++;if(!res.headersSent)res.writeHead(502);res.end();});
        response.resume();
        return;
      }
      res.writeHead(response.statusCode,response.headers);
      response.pipe(res);
    });
  upstream.setTimeout(20000,()=>upstream.destroy());
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
  req.on('aborted',()=>upstream.destroy());
  if(raceBody!==undefined)upstream.end(raceBody);
  else req.pipe(upstream);
}
const fixture=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1:18081');
    assert.ok(req.url.startsWith('/')&&!req.url.startsWith('//'));
    if(url.pathname==='/__ci_submission_control'){
      requireWorker(req);
      if(req.method==='GET'){res.writeHead(submissionReady?200:425).end();return;}
      if(req.method==='POST'){
        assert.ok(submissionReady&&!submissionReleased&&assessmentReleased);
        assert.deepEqual(JSON.parse((await bodyBytes(req,1024)).toString()),{phase:'SUBMISSION_PERSISTED'});
        submissionReleased=true;res.writeHead(200).end();return;
      }
      throw Error('Unsupported submission control operation');
    }
    if(url.pathname==='/__ci_qa_control'){
      requireWorker(req);
      if(req.method==='GET'){
        if(url.searchParams.get('diagnostics')==='1'){
          res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({stage:qaStage,ready:qaReady,released:qaReleased,requests:qaRequests,replies:qaReplies,statuses:qaStatuses,outcomes:qaOutcomes,auxiliary:qaAuxiliaryRequests,nativeSubmits:qaNativeSubmits,referenceResolved:qaActionId!==undefined}));return;
        }
        res.writeHead(qaReady>qaReleased?200:425).end();return;
      }
      if(req.method==='POST'){
        assert.equal(qaReady,qaReleased+1);
        assert.deepEqual(JSON.parse((await bodyBytes(req,1024)).toString()),{phase:qaReady});
        qaReleased=qaReady;res.writeHead(200).end();return;
      }
      throw Error('Unsupported QA control operation');
    }
    if(url.pathname==='/__ci_upload_rejection_control'){
      requireWorker(req);
      if(req.method==='GET'){
        res.writeHead(rejectionReady>rejectionReleased?200:425).end();return;
      }
      if(req.method==='POST'){
        assert.equal(rejectionReady,rejectionReleased+1);
        assert.deepEqual(JSON.parse((await bodyBytes(req,1024)).toString()),{phase:rejectionReady});
        assert.equal(rejectedInfos,rejectionReady);
        assert.equal(infos,0);assert.equal(confirmationSigns,0);
        rejectionReleased=rejectionReady;
        res.writeHead(200).end();return;
      }
      throw Error('Unsupported rejection control operation');
    }
    if(url.pathname==='/__ci_assessment_control'){
      requireWorker(req);
      if(req.method==='GET'){
        res.writeHead(assessmentReady?200:425).end();return;
      }
      if(req.method==='POST'){
        assert.ok(committed&&assessmentReady&&!assessmentReleased);
        assert.deepEqual(JSON.parse((await bodyBytes(req,1024)).toString()),{phase:'ASSESSMENT_PERSISTED'});
        assessmentReleased=true;res.writeHead(200).end();return;
      }
      throw Error('Unsupported assessment control operation');
    }
    if(url.pathname==='/__ci_conversion_control'){
      requireWorker(req);
      if(req.method==='GET'){
        res.writeHead(conversionReady?200:425).end();return;
      }
      if(req.method==='POST'){
        assert.ok(conversionReady&&!committed&&processedBytes);
        const data=JSON.parse((await bodyBytes(req,8192)).toString());
        assert.deepEqual(data,{path:processedPath});
        committed=true;res.writeHead(200).end();return;
      }
      throw Error('Unsupported control operation');
    }
    if(!url.pathname.startsWith('/auth/v1/')&&!url.pathname.startsWith('/storage/v1/')){
      await forwardFrontend(req,res);return;
    }
    res.setHeader('content-type','application/json');
    const openingBucket='roleplay-opening-private';
    if(req.method==='GET'&&url.pathname==='/storage/v1/bucket/'+openingBucket){
      requireService(req);openingBucketChecks++;
      res.writeHead(200).end(JSON.stringify({id:openingBucket,name:openingBucket,public:false,
        file_size_limit:15*1024*1024,allowed_mime_types:['audio/webm','audio/mp4','audio/ogg','audio/mpeg']}));return;
    }
    const openingSign='/storage/v1/object/upload/sign/'+openingBucket+'/';
    const openingPlay='/storage/v1/object/sign/'+openingBucket+'/';
    const openingUploadToken='ci-synthetic-opening-upload';
    const openingPlaybackToken='ci-synthetic-opening-read';
    if(url.pathname.startsWith(openingSign)){
      const path=url.pathname.slice(openingSign.length);
      assert.match(path,/^openings\/ci-browser-roleplay-own\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webm$/);
      if(req.method==='POST'){
        requireService(req);assert.equal(openingPath,undefined);assert.notEqual(req.headers['x-upsert'],'true');
        await bodyBytes(req,8192);openingPath=path;openingSigns++;
        res.writeHead(200).end(JSON.stringify({url:'/object/upload/sign/'+openingBucket+'/'+path+'?token='+openingUploadToken}));return;
      }
      if(req.method==='PUT'){
        assert.equal(path,openingPath);assert.equal(url.searchParams.get('token'),openingUploadToken);
        assert.equal(req.headers.apikey,anon);assert.equal(req.headers['x-upsert'],'false');
        assert.equal(openingBytes,undefined);
        const raw=await bodyBytes(req,2*1024*1024);
        if((req.headers['content-type']??'').startsWith('multipart/form-data;')){
          const form=await new Request(origin,{method:'POST',headers:{'content-type':req.headers['content-type']},body:raw}).formData();
          const files=[...form.values()].filter(value=>value instanceof Blob);
          assert.equal(files.length,1);openingBytes=Buffer.from(await files[0].arrayBuffer());
        }else{
          assert.match(req.headers['content-type']??'',/^audio\/webm(?:;.*)?$/);openingBytes=raw;
        }
        assert.ok(openingBytes.length>100);assert.equal(openingBytes.subarray(0,4).toString('hex'),'1a45dfa3');
        openingUploads++;
        res.writeHead(200).end(JSON.stringify({Key:openingBucket+'/'+path}));return;
      }
    }
    if(url.pathname.startsWith(openingPlay)){
      const path=url.pathname.slice(openingPlay.length);
      assert.equal(path,openingPath);assert.ok(openingBytes);
      if(req.method==='POST'){
        requireService(req);
        const data=JSON.parse((await bodyBytes(req,8192)).toString());
        // The server-side decoder signs for 120 seconds; administrative
        // playback uses the adapter's one-hour default. Accept both contracts
        // while keeping the signed token scoped to the active review phase.
        assert.ok(data.expiresIn===120||data.expiresIn===3600);
        const isDedicatedQa=qaReleased>=1;
        const token=isDedicatedQa?'ci-synthetic-qa-opening-read':openingPlaybackToken;
        if(isDedicatedQa)qaOpeningSigns++;else openingReadSigns++;
        res.writeHead(200).end(JSON.stringify({signedURL:'/object/sign/'+openingBucket+'/'+path+'?token='+token}));return;
      }
      if(req.method==='GET'){
        const token=url.searchParams.get('token');
        assert.ok(token===openingPlaybackToken||(qaReleased>=1&&token==='ci-synthetic-qa-opening-read'));
        if(token===openingPlaybackToken)openingReads++;else qaOpeningReads++;
        res.writeHead(200,{'content-type':'audio/webm','content-length':String(openingBytes.length),'cache-control':'no-store'}).end(openingBytes);return;
      }
    }
    const storage='/storage/v1/object/';
    if(url.pathname.startsWith(storage)){
      const relative=url.pathname.slice(storage.length);
      const signing='upload/sign/roleplay-audio/';
      const info='info/roleplay-audio/';
      const playback='sign/roleplay-audio/';
      const rawPrefix='roleplay-audio/';
      if(req.method==='GET'&&[rawPrefix+authorizedPath,'authenticated/'+rawPrefix+authorizedPath].includes(relative)){
        requireWorker(req);assert.ok(conversionReady&&storedBytes);
        assert.equal(workerReads,0);workerReads++;
        res.writeHead(200,{'content-type':'audio/webm','content-length':String(storedBytes.length)}).end(storedBytes);return;
      }
      if(req.method==='POST'&&relative.startsWith(rawPrefix)){
        requireWorker(req);assert.ok(conversionReady&&storedBytes&&workerReads===1);
        const path=relative.slice(rawPrefix.length);
        assert.ok(validProcessedPath(path));
        assert.equal(req.headers['content-type'],'audio/mpeg');
        assert.equal(req.headers['x-upsert'],'false');
        assert.equal(processedBytes,undefined);
        processedBytes=await bodyBytes(req,2*1024*1024);
        assert.ok(processedBytes.length>100);
        processedPath=path;workerWrites++;
        res.writeHead(200).end(JSON.stringify({Key:rawPrefix+path}));return;
      }
      if(req.method==='GET'&&relative.startsWith(playback)){
        assert.ok(committed&&processedBytes);
        assert.equal(relative.slice(playback.length),processedPath);
        assert.equal(url.searchParams.get('token'),playbackToken);
        mp3Reads++;
        const headers={'content-type':'audio/mpeg','accept-ranges':'bytes','cache-control':'no-store'};
        const range=req.headers.range;
        if(range){
          const match=/^bytes=(\d+)-(\d*)$/.exec(range);
          if(!match){res.writeHead(416,{'content-range':'bytes */'+processedBytes.length}).end();return;}
          const start=Number(match[1]),end=match[2]?Math.min(Number(match[2]),processedBytes.length-1):processedBytes.length-1;
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=processedBytes.length){
            res.writeHead(416,{'content-range':'bytes */'+processedBytes.length}).end();return;
          }
          const bytes=processedBytes.subarray(start,end+1);
          res.writeHead(206,{...headers,'content-range':'bytes '+start+'-'+end+'/'+processedBytes.length,'content-length':String(bytes.length)}).end(bytes);return;
        }
        res.writeHead(200,{...headers,'content-length':String(processedBytes.length)}).end(processedBytes);return;
      }
      if(req.method==='POST'&&relative.startsWith(signing)){
        requireService(req);
        const path=relative.slice(signing.length);
        assert.match(path,objectPattern);
        assert.equal(authorizedPath,undefined);
        assert.notEqual(req.headers['x-upsert'],'true');
        await bodyBytes(req,8192);
        authorizedPath=path;uploadSigns++;
        res.writeHead(200).end(JSON.stringify({url:'/object/upload/sign/roleplay-audio/'+path+'?token='+uploadToken}));return;
      }
      if(req.method==='PUT'&&relative.startsWith(signing)){
        assert.equal(relative.slice(signing.length),authorizedPath);
        assert.ok(authorizedPath);
        assert.equal(url.searchParams.get('token'),uploadToken);
        assert.equal(req.headers.apikey,anon);
        assert.equal(req.headers['x-upsert'],'false');
        assert.equal(storedBytes,undefined);
        const raw=await bodyBytes(req,2*1024*1024);
        if((req.headers['content-type']??'').startsWith('multipart/form-data;')){
          const form=await new Request(origin,{method:'POST',headers:{'content-type':req.headers['content-type']},body:raw}).formData();
          const files=[...form.values()].filter(value=>value instanceof Blob);
          assert.equal(files.length,1);
          assert.match(files[0].type,/^audio\/webm(?:;.*)?$/);
          storedBytes=Buffer.from(await files[0].arrayBuffer());
        }else{
          assert.match(req.headers['content-type']??'',/^audio\/webm(?:;.*)?$/);
          storedBytes=raw;
        }
        assert.ok(storedBytes.length>100);
        assert.equal(storedBytes.subarray(0,4).toString('hex'),'1a45dfa3');
        uploads++;
        // The full object was stored, but the browser sees a failed reply.
        lostUploadReplies++;
        res.writeHead(502).end(JSON.stringify({message:'Synthetic upload reply unavailable'}));return;
      }
      if(req.method==='GET'&&relative.startsWith(info)){
        requireService(req);assert.equal(relative.slice(info.length),authorizedPath);assert.ok(storedBytes);
        if(infoMode==='absent'){
          rejectedInfos++;
          res.writeHead(404).end(JSON.stringify({statusCode:'404',error:'not_found',message:'Synthetic object unavailable'}));return;
        }
        if(infoMode==='mismatch'){
          rejectedInfos++;
          res.writeHead(200).end(JSON.stringify({id:'ci-audio-object',name:authorizedPath,metadata:{size:storedBytes.length-1,mimetype:'audio/webm'}}));return;
        }
        assert.equal(infoMode,'valid');
        infos++;
        res.writeHead(200).end(JSON.stringify({id:'ci-audio-object',name:authorizedPath,metadata:{size:storedBytes.length,mimetype:'audio/webm'}}));return;
      }
      if(req.method==='POST'&&relative.startsWith(playback)){
        requireService(req);
        const path=relative.slice(playback.length);
        const data=JSON.parse((await bodyBytes(req,8192)).toString());
        if(path===authorizedPath){
          assert.ok(storedBytes);assert.ok(!committed);
          assert.ok([604800,3600].includes(data.expiresIn));
          if(data.expiresIn===604800)confirmationSigns++;else readSigns++;
        }else{
          assert.equal(path,processedPath);assert.ok(processedBytes);
          if(data.expiresIn===86400){assert.ok(submissionReleased);adminSigns++;}
          else{assert.equal(data.expiresIn,3600);mp3Signs++;}
          assert.ok(data.expiresIn===3600||(submissionReleased&&data.expiresIn===86400));
          if(data.expiresIn===86400)qaMp3Signs++;else mp3Signs++;
        }
        res.writeHead(200).end(JSON.stringify({signedURL:'/object/sign/roleplay-audio/'+path+'?token='+playbackToken}));return;
      }
    }
    if(req.method==='POST'&&url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
      assert.equal(req.headers.apikey,anon);
      let body='';
      for await(const chunk of req){body+=chunk.toString();assert.ok(body.length<8192);}
      const data=JSON.parse(body);
      assert.ok([email,candidateEmail,adminEmail].includes(data.email));
      assert.ok([email,candidateEmail,qaEmail,qaOtherEmail].includes(data.email));
      assert.ok([password,'incorrect-password'].includes(data.password));
      signIns++;
      res.writeHead(400).end(JSON.stringify({code:'invalid_credentials',msg:'Invalid login credentials'}));return;
    }
    if(req.method==='GET'&&url.pathname==='/auth/v1/admin/users'){
      assert.equal(req.headers.apikey,service);
      assert.equal(req.headers.authorization,'Bearer '+service);
      adminReads++;
      res.writeHead(200).end(JSON.stringify({users:[],aud:'authenticated'}));return;
    }
    unexpected++;
    res.writeHead(404).end(JSON.stringify({message:'Synthetic route unavailable'}));
  }catch{unexpected++;res.writeHead(400).end(JSON.stringify({message:'Synthetic request rejected'}));}
});
let browser;
try{
  fixture.listen(18081,'127.0.0.1');
  await once(fixture,'listening');
  // Use full Chromium's new headless mode and its built-in synthetic
  // audio device, avoiding the headless shell/file-capture combination.
  // Permission remains explicitly scoped to the actual loopback page.
  browser=await chromium.launch({channel:'chromium',headless:true,args:[
    '--use-fake-device-for-media-stream',
  ]});
  const context=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
  // Defence in depth in addition to network-none. No external browser traffic.
  const privateRoute=route=>{
    const target=new URL(route.request().url());
    if(target.href===ownAudio&&route.request().method()==='GET'){
      const range=route.request().headers().range;
      const headers={'content-type':'audio/wav','accept-ranges':'bytes','cache-control':'no-store'};
      baseReads++;
      if(range){
        const match=/^bytes=(\d+)-(\d*)$/.exec(range);
        if(!match)return route.fulfill({status:416,headers:{'content-range':'bytes */'+baseAudio.length}});
        const start=Number(match[1]),end=match[2]?Math.min(Number(match[2]),baseAudio.length-1):baseAudio.length-1;
        if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=baseAudio.length)
          return route.fulfill({status:416,headers:{'content-range':'bytes */'+baseAudio.length}});
        const body=baseAudio.subarray(start,end+1);
        return route.fulfill({status:206,headers:{...headers,'content-range':'bytes '+start+'-'+end+'/'+baseAudio.length,'content-length':String(body.length)},body});
      }
      return route.fulfill({status:200,headers:{...headers,'content-length':String(baseAudio.length)},body:baseAudio});
    }
    return origins.has(target.origin)?route.continue():route.abort();
  };
  await context.route('**/*',privateRoute);
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  const errors=[];
  function observePageErrors(target,actor){
    let navigation=0,documentRequest,startedAt=0,documentState='none',domReady=false,loaded=false;
    target.on('request',request=>{
      if(!request.isNavigationRequest()||request.resourceType()!=='document')return;
      try{if(request.frame()!==target.mainFrame())return;}catch{return;}
      navigation++;
      documentRequest=request;
      startedAt=Date.now();
      documentState='requested';
      domReady=false;loaded=false;
    });
    target.on('response',response=>{if(response.request()===documentRequest)documentState='headers';});
    target.on('requestfinished',request=>{if(request===documentRequest)documentState='complete';});
    target.on('requestfailed',request=>{if(request===documentRequest)documentState='failed';});
    target.on('domcontentloaded',()=>{domReady=true;});
    target.on('load',()=>{loaded=true;});
    target.on('pageerror',error=>{
      const category=classifyPageError(error);
      let path;
      try{path=new URL(target.url()).pathname;}catch{path='';}
      const surface=path==='/admin/roleplays/'+ownSession?'qa':
        path==='/admin/roleplays/'+lowSession?'qa-low':
        path==='/admin/roleplays/'+criticalSession?'qa-critical':
        path==='/roleplays/'+ownSession?'roleplay':path==='/candidate'?'candidate':
        path==='/login'?'login':'other';
      const entry={actor,surface,stage:qaStage,category,navigation,documentState,domReady,loaded,
        elapsedMs:startedAt?Math.min(120000,Math.max(0,Date.now()-startedAt)):null,
        ...(category==='react-418'?hydrationEvidence(error):{})};
      errors.push(entry);
      console.error('CI browser exception: '+JSON.stringify(entry));
    });
  }
  observePageErrors(page,'primary');
  await page.goto(origin+'/login?next=%2Flogin%3Fci%3Dauthenticated',{waitUntil:'domcontentloaded'});
  const admin=page.getByRole('button',{name:'Administrador',exact:true});
  const interpreter=page.getByRole('button',{name:'Intérprete',exact:true});
  const submit=page.getByRole('button',{name:'Iniciar sesión',exact:true});
  // Next.js also renders a route-announcer with role=alert. Match
  // the precise authentication message rather than choosing an index
  // or accepting an unrelated alert.
  const authAlert=message=>page.getByRole('alert').filter({hasText:message});
  async function expectAuthAlert(message){
    const alert=authAlert(message);
    await alert.waitFor({state:'visible'});
    assert.equal(await alert.count(),1);
    assert.equal((await alert.innerText()).trim(),message);
  }
  async function heading(name){
    await page.getByRole('heading',{name,exact:true}).waitFor({state:'visible'});
  }
  // A user-driven state change proves hydration, not just HTML delivery.
  // Retry clicks across initial hydration without sleeping unconditionally.
  const hydrationDeadline=Date.now()+15000;
  while(Date.now()<hydrationDeadline){
    await admin.click();
    if(await page.getByRole('heading',{name:'Portal de Administración',exact:true}).isVisible())break;
    await delay(200);
  }
  await heading('Portal de Administración');
  await interpreter.click();
  await heading('Acceso a tu cuenta');
  async function login(value,account=email){
    await page.getByLabel('Correo electrónico',{exact:true}).fill(account);
    await page.getByLabel('Contraseña',{exact:true}).fill(value);
    const response=page.waitForResponse(r=>r.request().method()==='POST'&&
      Boolean(r.request().headers()['next-action'])&&new URL(r.url()).pathname==='/login');
    await submit.click();
    const action=await response;
    assert.equal(action.status(),200);
  }
  async function session(){
    const response=await context.request.get(origin+'/api/auth/session',{maxRedirects:0});
    assert.equal(response.status(),200);
    return response.json();
  }
  async function protectedStatus(){
    const response=await context.request.get(origin+'/api/admin/roleplays/library/topics/readiness',{maxRedirects:0});
    return response.status();
  }
  assert.equal(await protectedStatus(),401);
  await login('incorrect-password');
  await expectAuthAlert('Credenciales inválidas o error de autenticación.');
  assert.ok(!(await session())?.user?.id);
  await admin.click();
  await heading('Portal de Administración');
  await login(password);
  await expectAuthAlert('Estas credenciales no corresponden al portal seleccionado.');
  assert.ok(!(await session())?.user?.id);
  assert.equal(await protectedStatus(),401);
  await interpreter.click();
  await heading('Acceso a tu cuenta');
  await login(password);
  await page.waitForURL(u=>origins.has(u.origin)&&u.pathname==='/login'&&u.search==='?ci=authenticated',{timeout:20000});
  const authenticated=await session();
  assert.equal(authenticated.user.id,'ci-browser-user');
  assert.equal(authenticated.user.email,email);
  assert.equal(authenticated.user.role,'INTERPRETER');
  assert.ok(!Object.hasOwn(authenticated.user,'password'));
  const cookies=await context.cookies();
  assert.ok(cookies.some(c=>['authjs.session-token','__Secure-authjs.session-token'].includes(c.name)&&c.httpOnly));
  assert.equal(await protectedStatus(),403);

  // These requests are real browser fetches with the browser cookie jar,
  // not mocked frontend responses or manually injected session cookies.
  async function roleplayRequest(path,method,body,status){
    const result=await page.evaluate(async ({path,method,body})=>{
      const response=await fetch(path,{
        method,credentials:'same-origin',redirect:'error',
        ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
        signal:AbortSignal.timeout(10000),
      });
      return {status:response.status,cache:response.headers.get('cache-control'),
        vary:response.headers.get('vary'),body:await response.json()};
    },{path,method,body});
    assert.equal(result.status,status,path+' unexpected HTTP status');
    assert.match(result.cache??'',/private/);
    assert.match(result.cache??'',/no-store/);
    assert.match(result.vary??'',/Cookie/i);
    assert.match(result.vary??'',/Authorization/i);
    assert.equal(result.body.success,status===200);
    if(status!==200)assert.ok(!Object.hasOwn(result.body,'data'));
    return result.body;
  }
  const start=(token,status)=>roleplayRequest('/api/roleplay/start','POST',{token},status);
  const read=(id,status)=>roleplayRequest('/api/roleplay/session/'+id,'GET',undefined,status);
  const roleplayCookies=async()=>(await context.cookies()).filter(c=>c.name==='roleplay_session');
  // An authenticated, unrelated interpreter must not start this candidate's
  // invitation even with the correct token. No invitation cookie is minted.
  await start(ownToken,403);
  assert.equal((await roleplayCookies()).length,0);
  await read(ownSession,403);
  await context.clearCookies();
  assert.equal(await protectedStatus(),401);
  assert.ok(!(await session())?.user?.id);
  await start(ownToken,401);
  assert.equal((await roleplayCookies()).length,0);

  // The candidate signs in through the same actual Server Action and Auth.js
  // provider. Their persisted recruitment identity supplies ownership.
  await page.goto(origin+'/login?next=%2Flogin%3Fci%3Dcandidate',{waitUntil:'domcontentloaded'});
  const candidateHydrationDeadline=Date.now()+15000;
  while(Date.now()<candidateHydrationDeadline){
    await admin.click();
    if(await page.getByRole('heading',{name:'Portal de Administración',exact:true}).isVisible())break;
    await delay(200);
  }
  await heading('Portal de Administración');
  await interpreter.click();
  await heading('Acceso a tu cuenta');
  await login(password,candidateEmail);
  await page.waitForURL(u=>origins.has(u.origin)&&u.pathname==='/login'&&u.search==='?ci=candidate',{timeout:20000});
  const candidateSession=await session();
  assert.equal(candidateSession.user.id,'ci-browser-candidate-user');
  assert.equal(candidateSession.user.email,candidateEmail);
  assert.equal(candidateSession.user.role,'INTERPRETER'); // Auth.js RBAC role; effective candidate identity is resolved by the server.
  assert.equal((await roleplayCookies()).length,0);
  await read(ownSession,403); // identity alone is insufficient
  await start(foreignToken,403);
  assert.equal((await roleplayCookies()).length,0);
  const started=await start(ownToken,200);
  assert.deepEqual(started.data,{sessionId:ownSession,baseAudioUrl:null});
  const bound=await roleplayCookies();
  assert.equal(bound.length,1);
  assert.equal(bound[0].value,ownSession);
  assert.equal(bound[0].httpOnly,true);
  assert.equal(bound[0].secure,true);
  assert.equal(bound[0].path,'/');
  assert.equal(bound[0].sameSite,'Lax');
  const resumed=await start(ownToken,200); // fifth request within the real rate limit
  assert.deepEqual(resumed.data,started.data);
  assert.equal((await roleplayCookies())[0].value,ownSession);
  const detail=(await read(ownSession,200)).data;
  assert.equal(detail.id,ownSession);
  assert.equal(detail.status,'STARTED');
  assert.equal(detail.baseAudioUrl,null);
  assert.equal(detail.openingPlaybackLocked,true);
  assert.equal(detail.scenarios.length,1);
  const scenario=detail.scenarios[0];
  assert.equal(scenario.id,'ci-browser-scenario-own');
  assert.equal(scenario.baseAudioUrl,'');
  assert.equal(scenario.scriptPrompt,null);
  assert.equal(scenario.interpretationDirection,undefined);
  assert.deepEqual(scenario.responses,[]);
  for(const key of ['expectedKeys','studioTurn','studioSpeaker','studioLanguage','sourceStartSec','sourceEndSec']){
    assert.ok(!Object.hasOwn(scenario,key),'Private evaluator field exposed');
  }
  assert.ok(!JSON.stringify(detail).includes('ci-private-evaluator-key'));
  await read(foreignSession,403);

  // Navigate to the actual compiled exercise using the real bound cookie.
  // CSP remains enforced; only the exact synthetic media request is fulfilled.
  const exercise=await page.goto(origin+'/roleplays/'+ownSession,{waitUntil:'domcontentloaded'});
  assert.equal(exercise.status(),200);
  const mediaOrigin=new URL(page.url()).origin;
  assert.equal(mediaOrigin,origin,'The browser and compiled Storage SDK must have the same origin');
  const csp=exercise.headers()['content-security-policy']??'';
  assert.ok(csp.split(';').some(d=>d.trim().startsWith("connect-src 'self'")),
    'The compiled connection policy must remain present');
  await context.grantPermissions(['microphone'],{origin:mediaOrigin});
  await heading('Protocolo de apertura bilingüe');
  assert.equal(await page.getByRole('heading',{name:'Synthetic scenario',exact:true}).count(),0);
  assert.equal(baseReads,0);
  assert.deepEqual((await roleplayRequest('/api/roleplay/session/'+ownSession+'/opening','GET',undefined,200)).data,{state:'pending'});
  await roleplayRequest('/api/roleplay/session/'+foreignSession+'/opening','GET',undefined,403);
  // Real opening recorder, upload SDK, private bucket metadata, FFmpeg
  // verification and reservation/confirmation transaction.
  await beginRecording();
  await page.getByText('00:01',{exact:true}).waitFor({state:'visible'});
  await page.getByRole('button',{name:'Detener Grabación',exact:true}).click();
  await verifyPreview();
  await page.getByRole('button',{name:'Guardar y Continuar',exact:true}).click();
  await heading('Synthetic scenario');
  assert.equal(openingSigns,1);assert.equal(openingUploads,1);
  assert.equal(openingReadSigns,1);assert.equal(openingReads,1);
  assert.equal(openingBucketChecks,2);
  const unlocked=(await read(ownSession,200)).data;
  assert.equal(unlocked.openingPlaybackLocked,undefined);
  assert.equal(unlocked.baseAudioUrl,ownAudio);
  assert.equal(unlocked.scenarios[0].baseAudioUrl,ownAudio);
  assert.equal(unlocked.scenarios[0].interpretationDirection,'en-es');
  assert.deepEqual(unlocked.scenarios[0].responses,[]);
  console.log('CI bilingual opening: clinical audio locked before real recorded opening, unlocked after private upload and server decode.');
  console.log('CI browser media: exercise loaded, microphone permission scoped to actual origin.');
  const gate=page.getByRole('button',{name:'Escucha el audio completo para continuar',exact:true});
  await gate.waitFor({state:'visible'});
  assert.equal(await gate.isDisabled(),true);
  const seek=page.getByRole('slider',{name:'Posición del audio base',exact:true});
  assert.equal(await seek.isDisabled(),true);
  const base=page.locator('audio');
  assert.equal(await base.count(),1);
  await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&a.readyState>=2&&Number.isFinite(a.duration)&&a.duration>1.9;});
  assert.equal(await base.evaluate(a=>a.currentSrc),ownAudio);
  await page.getByRole('button',{name:'Reproducir audio base',exact:true}).click();
  await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&a.ended&&a.currentTime>=1.9;});
  const advance=page.getByRole('button',{name:'Grabar respuesta',exact:true});
  await advance.waitFor({state:'visible'});
  assert.equal(await advance.isEnabled(),true);
  assert.equal(await seek.isEnabled(),true);
  assert.ok(baseReads>0);
  await advance.click();
  await heading('Grabar tu respuesta');
  console.log('CI browser media: native base playback ended and recording gate opened.');

  // Independently exercise the same native browser APIs and constraints as
  // Recorder before interacting with it. This is diagnostic, not a fallback:
  // the real UI must still perform both recordings below. No API is replaced.
  const capability=await page.evaluate(async()=>{
    const knownNames=['NotAllowedError','NotFoundError','NotReadableError',
      'OverconstrainedError','AbortError','SecurityError','TypeError',
      'NotSupportedError','InvalidStateError','TimeoutError'];
    let stage='permission',stream,recorder;
    const state={secure:window.isSecureContext,permission:'unknown',policy:'unknown'};
    const policy=document.permissionsPolicy??document.featurePolicy;
    if(policy)state.policy=policy.allowsFeature('microphone')?'allowed':'denied';
    try{
      const permission=await navigator.permissions.query({name:'microphone'});
      state.permission=permission.state;
      stage='capture';
      stream=await Promise.race([
        navigator.mediaDevices.getUserMedia({audio:{
          echoCancellation:true,noiseSuppression:true,autoGainControl:true,
        }}),
        new Promise((_,reject)=>setTimeout(()=>reject(new DOMException('Capture deadline','TimeoutError')),8000)),
      ]);
      const track=stream.getAudioTracks()[0];
      if(!track||track.readyState!=='live')return {...state,ok:false,stage:'track',error:'NO_LIVE_TRACK'};
      stage='recorder';
      const mime=MediaRecorder.isTypeSupported('audio/webm;codecs=opus')?'audio/webm;codecs=opus':'audio/webm';
      recorder=new MediaRecorder(stream,{mimeType:mime});
      let bytes=0;
      recorder.ondataavailable=event=>{bytes+=event.data.size;};
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new DOMException('Recorder deadline','TimeoutError')),5000);
        recorder.onstop=()=>{clearTimeout(timer);resolve();};
        recorder.onerror=()=>{clearTimeout(timer);reject(new DOMException('Recorder error','NotReadableError'));};
        recorder.start(100);
        setTimeout(()=>{if(recorder.state!=='inactive')recorder.stop();},700);
      });
      return {...state,ok:bytes>100,stage:'recorder',bytes};
    }catch(error){
      return {...state,ok:false,stage,error:knownNames.includes(error?.name)?error.name:'OTHER'};
    }finally{
      if(recorder&&recorder.state!=='inactive')recorder.stop();
      stream?.getTracks().forEach(track=>track.stop());
    }
  });
  // Fixed diagnostics: no URLs, labels, device IDs, tokens or raw errors.
  console.log('CI browser media capability: '+JSON.stringify(capability));
  assert.equal(capability.secure,true);
  assert.equal(capability.permission,'granted');
  assert.notEqual(capability.policy,'denied');
  assert.equal(capability.ok,true,'Native synthetic microphone preflight failed');

  async function beginRecording(){
    await page.getByRole('button',{name:'Comenzar Grabación',exact:true}).click();
    const recording=page.getByText('Grabando en curso...',{exact:true});
    const rejected=page.getByText('Acceso al micrófono denegado. Permite el uso del micrófono en tu navegador.',{exact:true});
    await recording.or(rejected).waitFor({state:'visible'});
    assert.equal(await rejected.isVisible(),false,'Recorder UI reported a microphone error after native preflight');
    assert.equal(await recording.isVisible(),true,'Recorder UI did not enter recording state');
  }
  async function verifyPreview(){
    await heading('Revisar tu respuesta');
    const audio=page.locator('audio');
    assert.equal(await audio.count(),1);
    await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&a.readyState>=2&&a.currentSrc.startsWith('blob:');});
    const url=await audio.evaluate(a=>a.currentSrc);
    // Native HTMLMediaElement playback verifies the recorded WebM can
    // actually be decoded. WebM MediaRecorder blobs may have duration=Infinity.
    await audio.evaluate(a=>a.play());
    await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&a.currentTime>=0.3;});
    await audio.evaluate(a=>a.pause());
    assert.equal(await audio.evaluate(a=>a.error===null),true);
    return url;
  }
  await beginRecording();
  await page.getByText('00:01',{exact:true}).waitFor({state:'visible'});
  await page.getByRole('button',{name:'Detener Grabación',exact:true}).click();
  const firstPreview=await verifyPreview();
  await page.getByRole('button',{name:'Volver a Grabar',exact:true}).click();
  await heading('Grabar tu respuesta');
  assert.equal(await page.locator('audio').count(),0);
  await beginRecording();
  // The synthetic scenario has a three-second limit. Let the real timer
  // stop recording automatically, then verify the second distinct preview.
  const secondPreview=await verifyPreview();
  assert.notEqual(secondPreview,firstPreview);
  await page.getByText('Duración: 00:03',{exact:true}).waitFor({state:'visible'});
  assert.equal(await page.getByRole('button',{name:'Guardar y Continuar',exact:true}).isEnabled(),true);
  assert.equal(uploadSigns,0);
  assert.equal(uploads,0);
  // Save via the real UI, Server Actions and browser Supabase SDK.
  // Reject unavailable metadata, then a mismatched size, without
  // discarding the local recording or permitting DB writes. Only the fixture
  // metadata changes; the stored bytes stay unchanged throughout.
  const saveAudio=page.getByRole('button',{name:'Guardar y Continuar',exact:true});
  const uncertainMessage='No se recibió la confirmación de subida. Pulsa Guardar y Continuar para verificar el mismo archivo sin volver a subirlo.';
  const rejectionMessage='No se pudo verificar la subida. Reintenta la confirmación de esta grabación o consulta el estado recargando la página antes de iniciar otra.';
  async function checkRejectedUpload(phase){
    await saveAudio.click();
    await page.getByText(uncertainMessage,{exact:true}).waitFor({state:'visible'});
    await page.getByText(rejectionMessage,{exact:true}).first().waitFor({state:'visible'});
    await heading('Revisar tu respuesta');
    assert.equal(await saveAudio.isEnabled(),true);
    assert.equal(await page.getByRole('heading',{name:'Autoevaluación',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Volver a Grabar',exact:true}).isDisabled(),true);
    assert.equal(await page.locator('audio').evaluate(a=>a.currentSrc),secondPreview);
    assert.equal(uploadSigns,1);assert.equal(uploads,1);assert.equal(lostUploadReplies,1);
    assert.equal(rejectedInfos,phase);assert.equal(infos,0);assert.equal(confirmationSigns,0);
    const notConfirmed=(await read(ownSession,200)).data;
    assert.equal(notConfirmed.currentScenarioIndex,0);
    assert.ok(['STARTED','IN_PROGRESS'].includes(notConfirmed.status));
    assert.equal(notConfirmed.scenarios[0].responses.length,0);
    rejectionReady=phase;
    const until=Date.now()+25000;
    while(rejectionReleased!==phase&&Date.now()<until)await delay(100);
    assert.equal(rejectionReleased,phase,'Supervisor did not verify rejected upload database state');
  }
  await checkRejectedUpload(1);
  const storedDigest=createHash('sha256').update(storedBytes).digest('hex');
  infoMode='mismatch';
  await checkRejectedUpload(2);
  assert.equal(createHash('sha256').update(storedBytes).digest('hex'),storedDigest);
  assert.equal(unexpected,0);
  infoMode='valid';
  console.log('CI browser upload rejection: absent object metadata and mismatched size blocked; local audio and stored bytes preserved.');
  // Reload before any response has been committed. Only scoped metadata
  // may survive in sessionStorage, not the local blob or upload token.
  const hint=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('roleplay-upload-recovery-v1')));
  assert.deepEqual(Object.keys(hint).sort(),['createdAt','durationSec','path','scenarioId','sessionId','size','userId']);
  assert.equal(hint.path,authorizedPath);assert.equal(hint.size,storedBytes.length);
  assert.equal(hint.durationSec,3);assert.equal(hint.sessionId,ownSession);
  assert.equal(hint.scenarioId,'ci-browser-scenario-own');
  assert.equal(hint.userId,'ci-browser-candidate-user');
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Recuperar grabación pendiente');
  assert.equal(await page.locator('audio').count(),0);
  assert.equal(infos,0);assert.equal(confirmationSigns,0);
  assert.equal(uploadSigns,1);assert.equal(uploads,1);
  // Explicit recovery still uses the same idempotent confirmation action.
  loseConfirmationResponse=true;
  await page.getByRole('button',{name:'Recuperar grabación',exact:true}).click();
  await page.getByText('No se pudo recuperar la grabación. Reintenta o consulta el estado antes de iniciar otra.',{exact:true}).waitFor({state:'visible'});
  assert.equal(lostUploadReplies,1);
  assert.equal(lostConfirmationResponses,2);
  assert.equal(confirmationRequests,2);
  assert.equal(loseConfirmationResponse,false);
  assert.equal(uploadSigns,1);assert.equal(uploads,1);
  await page.getByRole('button',{name:'Recuperar grabación',exact:true}).click();
  await heading('Autoevaluación');
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('roleplay-upload-recovery-v1')),null);
  assert.equal(openingSigns,1);assert.equal(openingUploads,1);assert.equal(openingReads,1);
  console.log('CI browser reload recovery: scoped metadata only, explicit recovery after bilingual opening refresh, same object and cleared hint.');
  assert.equal(confirmationRequests,3);
  assert.equal(uploadSigns,1);
  assert.equal(uploads,1);
  assert.equal(infos,1);
  assert.equal(confirmationSigns,1);
  assert.ok(storedBytes.length>100);
  const persisted=(await read(ownSession,200)).data;
  assert.equal(persisted.status,'IN_PROGRESS');
  assert.equal(persisted.currentScenarioIndex,0);
  assert.equal(persisted.scenarios[0].responses.length,1);
  const response=persisted.scenarios[0].responses[0];
  assert.equal(response.durationSec,3);
  assert.equal(response.selfScore,null);
  assert.equal(response.sourceAudioUrl,origin+'/storage/v1/object/sign/roleplay-audio/'+authorizedPath+'?token='+playbackToken);
  assert.ok(!Object.hasOwn(response,'sourceAudioPath'));
  assert.ok(!Object.hasOwn(response,'processedAudioPath'));
  // After automatic recovery, the normal reload must still restore the
  // response without another confirmation or upload.
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Autoevaluación');
  assert.equal(uploadSigns,1);
  assert.equal(uploads,1);
  assert.equal(infos,1);
  assert.equal(confirmationSigns,1);
  assert.ok(readSigns>=2);
  assert.equal(lostConfirmationResponses,2);
  assert.equal(confirmationRequests,3);
  assert.equal(lostUploadReplies,1);
  assert.equal(rejectedInfos,2);assert.equal(rejectionReleased,2);
  console.log('CI browser upload recovery: stored WebM reply lost, exact-size verification and same-object confirmation recovered without another upload.');
  console.log('CI browser confirmation recovery: both automatic replies lost, manual same-object replay recovered Autoevaluación without repeated upload.');
  console.log('CI browser media: actual UI upload, object metadata, confirmation and reload verified; bytes='+storedBytes.length+' sha256='+createHash('sha256').update(storedBytes).digest('hex'));
  // Release the external CI supervisor only after the browser proved the
  // upload and resume contract. It checks PENDING before starting the image
  // and signals completion only after checking the committed database row.
  conversionReady=true;
  const deadline=Date.now()+65000;
  while(!committed&&Date.now()<deadline)await delay(100);
  assert.equal(committed,true,'Worker completion was not verified by CI supervisor');
  assert.equal(workerReads,1);
  assert.equal(workerWrites,1);
  const converted=(await read(ownSession,200)).data;
  assert.equal(converted.status,'IN_PROGRESS');
  assert.equal(converted.currentScenarioIndex,0);
  assert.equal(converted.scenarios[0].responses.length,1);
  const mp3Url=origin+'/storage/v1/object/sign/roleplay-audio/'+processedPath+'?token='+playbackToken;
  assert.equal(converted.scenarios[0].responses[0].sourceAudioUrl,mp3Url);
  assert.equal(converted.scenarios[0].responses[0].durationSec,3);
  // SelfAssessment does not expose a playback control. Decode the URL
  // returned by the actual authorized endpoint using native browser audio.
  const downloaded=await page.evaluate(async url=>{
    const result=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(!result.ok||result.headers.get('content-type')!=='audio/mpeg')throw Error('MP3 playback fetch failed');
    const bytes=await result.arrayBuffer();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    const audio=document.createElement('audio');
    audio.id='ci-converted-audio';
    audio.src=URL.createObjectURL(new Blob([bytes],{type:'audio/mpeg'}));
    const button=document.createElement('button');
    button.id='ci-converted-play';
    button.textContent='CI: reproducir MP3 sintético';
    button.style.cssText='position:fixed;left:8px;bottom:8px;z-index:2147483647';
    button.addEventListener('click',()=>{void audio.play().catch(()=>{audio.dataset.playFailed='true';});});
    document.body.append(audio,button);
    return {digest,size:bytes.byteLength};
  },mp3Url);
  // An explicit click gives native media playback a user activation even
  // after reload. This is a harness control, not an application UI feature.
  await page.getByRole('button',{name:'CI: reproducir MP3 sintético',exact:true}).click();
  await page.waitForFunction(()=>{
    const a=document.getElementById('ci-converted-audio');
    return a&&(a.currentTime>=0.3||a.dataset.playFailed==='true');
  },undefined,{timeout:10000});
  const media=await page.locator('#ci-converted-audio').evaluate(a=>{
    const state={duration:a.duration,played:a.currentTime,error:a.error!==null||a.dataset.playFailed==='true'};
    a.pause();const url=a.src;a.removeAttribute('src');a.load();URL.revokeObjectURL(url);
    a.remove();document.getElementById('ci-converted-play').remove();
    return state;
  });
  const played={...downloaded,...media};
  assert.equal(played.digest,createHash('sha256').update(processedBytes).digest('hex'));
  assert.equal(played.size,processedBytes.length);
  assert.ok(played.duration>=2&&played.duration<=4.5);
  assert.ok(played.played>=0.3&&!played.error);
  assert.equal(mp3Reads,1);
  assert.ok(mp3Signs>=1);
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Autoevaluación');
  assert.equal(uploads,1);assert.equal(confirmationSigns,1);
  console.log('CI browser conversion: original browser WebM processed by real worker; committed MP3 signed, downloaded and decoded in authenticated browser.');
  // Complete the real five-dimension assessment, including the critical
  // error toggle and notes, rather than injecting a database score.
  const complete=page.getByRole('button',{name:'Completar Autoevaluación',exact:true});
  assert.equal(await complete.isDisabled(),true);
  const values=[['Protocolo',8],['Interpretación',9],['Idioma',7],['Servicio',10],['Técnico',6]];
  const expectedScore={protocol:8,interpretation:9,language:7,service:10,technical:6,criticalError:false};
  const notes='CI synthetic assessment: review complete.';
  for(let i=0;i<values.length;i++){
    const [label,value]=values[i];
    // Each criterion owns a distinct card and ten numeric buttons.
    const card=page.locator('div.p-4.rounded-2xl').filter({has:page.getByRole('heading',{name:label,exact:true})});
    assert.equal(await card.count(),1);
    await card.getByRole('button',{name:String(value),exact:true}).click();
    assert.equal(await complete.isEnabled(),i===values.length-1);
  }
  await page.getByRole('button',{name:'No, sin errores críticos',exact:true}).click();
  await page.getByRole('button',{name:'Sí, cometí error crítico',exact:true}).click();
  await page.getByRole('button',{name:'No, sin errores críticos',exact:true}).waitFor({state:'visible'});
  await page.getByPlaceholder('¿Algo que quieras anotar sobre esta respuesta? Dificultades, dudas, decisiones tomadas...').fill(notes);
  await complete.click();
  await heading('Resumen de tu evaluación');
  const reviewed=(await read(ownSession,200)).data;
  assert.equal(reviewed.status,'IN_PROGRESS');
  assert.equal(reviewed.currentScenarioIndex,1);
  assert.equal(reviewed.scenarios[0].responses.length,1);
  assert.deepEqual(reviewed.scenarios[0].responses[0].selfScore,expectedScore);
  assert.equal(reviewed.scenarios[0].responses[0].selfNotes,notes);
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Resumen de tu evaluación');
  const send=page.getByRole('button',{name:'Enviar para Evaluación QA',exact:true});
  assert.equal(await send.isEnabled(),true);
  assessmentReady=true;
  const assessmentDeadline=Date.now()+90000;
  while(!assessmentReleased&&Date.now()<assessmentDeadline)await delay(100);
  assert.equal(assessmentReleased,true,'Supervisor did not verify recovered pre-submission database state');
  // The supervisor replaced the frontend container after the assessment
  // committed. Reload with the existing session and obtain current actions.
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Resumen de tu evaluación');
  const recovered=(await read(ownSession,200)).data;
  assert.equal(recovered.status,'IN_PROGRESS');
  assert.equal(recovered.currentScenarioIndex,1);
  assert.equal(recovered.scenarios[0].responses.length,1);
  assert.deepEqual(recovered.scenarios[0].responses[0].selfScore,expectedScore);
  assert.equal(recovered.scenarios[0].responses[0].selfNotes,notes);
  assert.equal(recovered.scenarios[0].responses[0].sourceAudioUrl,mp3Url);
  assert.equal(uploadSigns,1);assert.equal(uploads,1);assert.equal(confirmationSigns,1);
  assert.equal(await send.isEnabled(),true);
  console.log('CI browser recovery: existing session and assessment recovered after frontend replacement, no repeated upload.');
  await send.click();
  await page.waitForURL(u=>origins.has(u.origin)&&u.pathname==='/candidate',{timeout:20000});
  await heading('Roleplay en evaluación');
  await heading('Enviado');
  assert.equal(await page.getByRole('button',{name:'Continuar Roleplay',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Reintentar Roleplay',exact:true}).count(),0);
  const submitted=(await read(ownSession,200)).data;
  assert.equal(submitted.status,'SUBMITTED');
  assert.equal(submitted.currentScenarioIndex,1);
  assert.equal(submitted.canCompleteSelfAssessment,false);
  assert.equal(submitted.baseAudioUrl,null);
  assert.equal(submitted.recordedAudioUrl,null);
  assert.equal(submitted.scenarios[0].baseAudioUrl,'');
  assert.equal(submitted.scenarios[0].responses.length,1);
  assert.deepEqual(submitted.scenarios[0].responses[0].selfScore,expectedScore);
  assert.equal(submitted.scenarios[0].responses[0].selfNotes,notes);
  assert.equal(submitted.scenarios[0].responses[0].sourceAudioUrl,mp3Url);
  assert.ok(!JSON.stringify(submitted).includes('ci-private-evaluator-key'));
  await page.goto(origin+'/roleplays/'+ownSession,{waitUntil:'domcontentloaded'});
  await heading('¡Evaluación Enviada!');
  assert.equal(await page.getByRole('button',{name:'Enviar para Evaluación QA',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Comenzar Grabación',exact:true}).count(),0);
  assert.equal(uploadSigns,1);assert.equal(uploads,1);assert.equal(confirmationSigns,1);
  assert.equal(await protectedStatus(),403);
  assert.equal(adminSigns,0,'Candidate must never obtain an administrative review signature');
  assert.equal(openingSigns,1);assert.equal(openingUploads,1);assert.equal(openingReadSigns,1);assert.equal(openingReads,1);
  assert.equal(await protectedStatus(),403);
  assert.equal(qaOpeningSigns,0,'Candidate must never receive an administrative opening signature');
  assert.equal(qaMp3Signs,0,'Candidate must never receive an administrative MP3 signature');
  console.log('CI browser submission: five saved criteria, persisted review stage, explicit submission, candidate portal and terminal receipt verified.');
  await page.goto(origin+'/login?ci=media-complete',{waitUntil:'domcontentloaded'});

  // Delete only the roleplay cookie, preserving the valid Auth.js session.
  await context.clearCookies({name:'roleplay_session'});
  assert.equal((await session()).user.id,'ci-browser-candidate-user');
  await read(ownSession,403);
  await context.clearCookies();
  assert.ok(!(await session())?.user?.id);
  assert.equal(signIns,4);
  assert.equal(adminReads,2);
  // Preserve candidate checks, then authenticate a distinct administrator.
  submissionReady=true;
  const submissionDeadline=Date.now()+25000;
  while(!submissionReleased&&Date.now()<submissionDeadline)await delay(100);
  assert.equal(submissionReleased,true,'Supervisor did not verify candidate submission');
  await page.goto(origin+'/login?next='+encodeURIComponent('/admin/roleplays/'+ownSession),{waitUntil:'domcontentloaded'});
  const adminHydrationDeadline=Date.now()+15000;
  while(Date.now()<adminHydrationDeadline){
    await admin.click();
    if(await page.getByRole('heading',{name:'Portal de Administración',exact:true}).isVisible())break;
    await delay(200);
  }
  await heading('Portal de Administración');
  await login(password,adminEmail);
  await page.waitForURL(u=>origins.has(u.origin)&&u.pathname==='/admin/roleplays/'+ownSession,{timeout:20000});
  await heading('Evaluación de roleplay');
  const qaSession=await session();
  assert.equal(qaSession.user.id,'ci-browser-admin-user');
  assert.equal(qaSession.user.email,adminEmail);
  assert.equal(qaSession.user.role,'ADMIN');
  assert.equal((await roleplayCookies()).length,0);
  const adminDetail=(await read(ownSession,200)).data;
  assert.equal(adminDetail.status,'SUBMITTED');
  assert.deepEqual(adminDetail.scenarios[0].expectedKeys,['ci-private-evaluator-key']);
  assert.deepEqual(adminDetail.scenarios[0].responses[0].selfScore,expectedScore);
  await page.getByText(notes,{exact:true}).waitFor({state:'visible'});
  await page.getByText('Respuesta registrada',{exact:true}).waitFor({state:'visible'});
  await page.getByText('Autoevaluada',{exact:true}).waitFor({state:'visible'});
  const responsePlayer=page.locator('audio[src="'+mp3Url+'"]');
  assert.equal(await responsePlayer.count(),1);
  await responsePlayer.evaluate(a=>{a.pause();a.currentTime=0;});
  // Native production audio element, not the candidate harness player.
  await responsePlayer.click();
  await responsePlayer.evaluate(a=>a.play());
  await page.waitForFunction(url=>Array.from(document.querySelectorAll('audio')).some(a=>a.currentSrc===url&&a.currentTime>=0.3&&a.error===null),mp3Url);
  await responsePlayer.evaluate(a=>a.pause());
  assert.ok(adminSigns>=1);
  assert.ok(mp3Reads>=2);
  const fields={protocolScore:9,interpretationScore:8.5,languageScore:8,serviceScore:9.5,technicalScore:7};
  for(const [name,value] of Object.entries(fields))await page.locator('input[name="'+name+'"]').fill(String(value));
  const critical=page.getByRole('checkbox',{name:'Flag: Error crítico Detected'});
  await critical.check();
  await page.getByText('0.00%',{exact:true}).waitFor({state:'visible'});
  await critical.uncheck();
  await page.getByText('85.75%',{exact:true}).waitFor({state:'visible'});
  await page.locator('textarea[name="comments"]').fill('CI synthetic QA: approved.');
  await page.getByRole('button',{name:'Enviar evaluación',exact:true}).click();
  await heading('Ya evaluado');
  await page.getByText('85.8%',{exact:true}).waitFor({state:'visible'});
  await page.getByText('Ninguna',{exact:true}).waitFor({state:'visible'});
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Ya evaluado');
  assert.equal(await page.getByRole('button',{name:'Enviar evaluación',exact:true}).count(),0);
  const evaluated=(await read(ownSession,200)).data;
  assert.equal(evaluated.status,'EVALUATED');
  assert.deepEqual(evaluated.scenarios[0].responses[0].selfScore,expectedScore);
  assert.equal(evaluated.scenarios[0].responses[0].sourceAudioUrl,mp3Url);
  await context.clearCookies();
  assert.equal(await protectedStatus(),401);
  assert.equal(signIns,5);
  assert.equal(adminReads,3);
  console.log('CI browser QA: separate administrator, actual review audio, weighted preview, real QA submission and terminal read-only view verified.');
  console.log('CI browser roleplay entry: anonymous and foreign ownership denied, actual candidate start/resume, private cookie, redacted session and cookie removal verified.');

  async function qaBarrier(phase){
    qaReady=phase;
    const deadline=Date.now()+30000;
    while(qaReleased!==phase&&Date.now()<deadline)await delay(100);
    assert.equal(qaReleased,phase,'QA supervisor did not release phase');
  }
  markQa('await-admin-provision');
  await qaBarrier(1); // Supervisor checks SUBMITTED and provisions only the synthetic admin.
  markQa('admin-login-and-playback');
  const closePrimaryFiberProbe=await attachHydrationFiberProbe(context,page,'primary');
  const qaPath='/admin/roleplays/'+ownSession;
  await page.goto(origin+'/login?next='+encodeURIComponent(qaPath),{waitUntil:'domcontentloaded'});
  const qaHydrationDeadline=Date.now()+15000;
  while(Date.now()<qaHydrationDeadline){
    await admin.click();
    if(await page.getByRole('heading',{name:'Portal de Administración',exact:true}).isVisible())break;
    await delay(200);
  }
  await heading('Portal de Administración');
  await login(password,qaEmail);
  await page.waitForURL(u=>origins.has(u.origin)&&u.pathname===qaPath,{timeout:20000});
  await heading('Evaluación de roleplay');
  // Obtain the progressive-enhancement metadata from the real authorized
  // HTML, not from a client-generated request or a hard-coded action ID.
  markQa('resolve-compiled-form-action');
  const qaHtml=await context.request.get(origin+qaPath,{maxRedirects:0,headers:{accept:'text/html'},timeout:15000});
  assert.equal(qaHtml.status(),200);
  const rawHtml=await qaHtml.text();
  assert.ok(rawHtml.length<=4*1024*1024,'Synthetic QA HTML exceeds limit');
  const actionEntries=await page.evaluate(html=>{
    const doc=new DOMParser().parseFromString(html,'text/html');
    const forms=[...doc.querySelectorAll('form')].filter(form=>form.querySelector('input[name="protocolScore"]'));
    if(forms.length!==1)return [];
    return [...forms[0].querySelectorAll('input[name],button[name]')]
      .filter(element=>element.name.startsWith('$ACTION_'))
      .map(element=>[element.name,element.value]);
  },rawHtml);
  qaActionId=resolveQaActionReference(actionEntries)??undefined;
  assert.ok(qaActionId,'Compiled QA form action reference not available');
  console.log('CI administrative QA: compiled form action reference resolved');
  const secondaryQaSession=await session();
  assert.equal(secondaryQaSession.user.id,qaId);assert.equal(secondaryQaSession.user.role,'ADMIN');
  await heading('Protocolo de apertura bilingüe');
  await page.getByText(notes,{exact:true}).waitFor({state:'visible'});
  const qaOpening=page.getByLabel('Grabación de apertura bilingüe',{exact:true});
  assert.ok((await qaOpening.getAttribute('src')).includes('roleplay-opening-private/'));
  await qaOpening.evaluate(a=>a.play());
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('audio')).some(a=>a.getAttribute('aria-label')==='Grabación de apertura bilingüe'&&a.currentTime>0.1&&a.error===null));
  await qaOpening.evaluate(a=>a.pause());
  const mp3=page.locator('audio[src*=".mp3?"]');
  assert.equal(await mp3.count(),1);
  await mp3.evaluate(a=>a.play());
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('audio')).some(a=>a.currentSrc.includes('.mp3?')&&a.currentTime>0.1&&a.error===null));
  await mp3.evaluate(a=>a.pause());
  assert.ok(qaOpeningSigns>=1&&qaOpeningReads>=1&&qaMp3Signs>=1);
  const qaForm=page.locator('form').filter({has:page.locator('input[name="protocolScore"]')});
  async function fillQaForm(complete,form=qaForm){
    for(const [field,value] of Object.entries(qaDimensions)){
      await form.locator('input[name="'+field+'"]').fill(String(value));
    }
    await form.getByText('86.50%',{exact:true}).waitFor({state:'visible'});
    await form.locator('textarea[name="comments"]').fill(expectedQaFields.comments);
    await form.locator('textarea[name="opening_notes"]').fill(expectedQaFields.opening_notes);
    for(const field of Object.keys(expectedQaFields).filter(key=>key.startsWith('opening_')&&key!=='opening_notes')){
      if(!complete&&field==='opening_clarity')continue;
      await form.locator('input[name="'+field+'"][value="'+expectedQaFields[field]+'"]').check();
    }
    const payload=await form.evaluate((form,keys)=>{
      const data=new FormData(form);
      return {valid:form.checkValidity(),critical:data.has('criticalError'),
        fields:Object.fromEntries(keys.map(key=>[key,data.getAll(key)]))};
    },Object.keys(expectedQaFields));
    assert.equal(payload.valid,complete);assert.equal(payload.critical,false);
    const expected=Object.fromEntries(Object.entries(expectedQaFields).map(([key,value])=>
      [key,!complete&&key==='opening_clarity'?[]:[value]]));
    // Avoid dumping even fixture form values on an unexpected assertion.
    assert.ok(JSON.stringify(payload.fields)===JSON.stringify(expected),'QA native form fields differ from expected');
    // Count native submit events on the exact form. The listener neither
    // modifies FormData nor interferes with React or the real action.
    await form.evaluate(form=>{
      window.__ciQaFormSubmits=0;
      form.addEventListener('submit',event=>{
        if(event.target===form&&event.submitter?.type==='submit')window.__ciQaFormSubmits++;
      },{capture:true,once:true});
    });
  }
  async function awaitQaReply(ordinal,outcome){
    const deadline=Date.now()+25000;
    while(qaReplies<ordinal&&Date.now()<deadline)await delay(100);
    assert.equal(qaRequests,ordinal);assert.equal(qaReplies,ordinal);
    assert.equal(qaStatuses[ordinal-1],200);assert.equal(qaOutcomes[ordinal-1],outcome);
  }
  markQa('fill-incomplete-form');
  await fillQaForm(false);
  // Deliberately bypass only native required-field validation, after
  // independently proving exactly one missing criterion.
  await qaForm.evaluate(form=>{form.noValidate=true;});
  markQa('submit-incomplete-form');
  await qaForm.getByRole('button',{name:'Enviar evaluación',exact:true}).click({timeout:15000});
  assert.equal(await page.evaluate(()=>window.__ciQaFormSubmits),1,'Missing native negative QA submit event');
  qaNativeSubmits++;
  await awaitQaReply(1,'rubric-rejected');
  markQa('incomplete-rubric-rejected');
  await qaBarrier(2);
  // Preserve the visible feedback requirement, but do not let a transient
  // UI failure prevent the independent SQL and valid-evaluation diagnosis.
  let negativeFeedbackVisible=false;
  try{
    await qaForm.getByText('Completa los cinco criterios de apertura bilingüe.',{exact:true}).waitFor({state:'visible',timeout:5000});
    negativeFeedbackVisible=true;
  }catch(error){if(error?.name!=='TimeoutError')throw error;}
  console.log('CI administrative QA negative feedback visible: '+negativeFeedbackVisible);
  // Use a fresh authoritative page after the negative action. The form
  // may have been reset or left in a transition by React.
  markQa('reload-after-rejection');
  await page.reload({waitUntil:'domcontentloaded',timeout:15000});
  await heading('Evaluación de roleplay');
  await qaForm.getByRole('button',{name:'Enviar evaluación',exact:true}).waitFor({state:'visible'});
  // Phase 2 installs the fixture-only failing recruitment event trigger.
  // This is a complete, valid evaluation, not another validation rejection.
  markQa('fill-faulted-form');
  await fillQaForm(true);
  markQa('submit-faulted-form');
  await qaForm.getByRole('button',{name:'Enviar evaluación',exact:true}).click({timeout:15000});
  assert.equal(await page.evaluate(()=>window.__ciQaFormSubmits),1);
  qaNativeSubmits++;
  await awaitQaReply(2,'evaluation-write-failed');
  await qaForm.getByText('No fue posible evaluar el roleplay. Inténtalo nuevamente.',{exact:true}).waitFor({state:'visible'});
  markQa('await-physical-rollback');
  await qaBarrier(3);
  // The supervisor verifies complete rollback and drops the trigger before
  // releasing this barrier. Retry through the actual compiled form.
  await page.reload({waitUntil:'domcontentloaded',timeout:15000});
  await heading('Evaluación de roleplay');
  await qaForm.getByRole('button',{name:'Enviar evaluación',exact:true}).waitFor({state:'visible'});
  markQa('prepare-independent-admin');
  const otherContext=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
  await otherContext.route('**/*',privateRoute);
  const otherPage=await otherContext.newPage();
  otherPage.setDefaultTimeout(15000);
  observePageErrors(otherPage,'secondary');
  const closeSecondaryFiberProbe=await attachHydrationFiberProbe(otherContext,otherPage,'secondary');
  await otherPage.goto(origin+'/login?next='+encodeURIComponent(qaPath),{waitUntil:'domcontentloaded'});
  const otherAdmin=otherPage.getByRole('button',{name:'Administrador',exact:true});
  const otherDeadline=Date.now()+15000;
  while(Date.now()<otherDeadline){
    await otherAdmin.click();
    if(await otherPage.getByRole('heading',{name:'Portal de Administración',exact:true}).isVisible())break;
    await delay(200);
  }
  await otherPage.getByRole('heading',{name:'Portal de Administración',exact:true}).waitFor({state:'visible'});
  await otherPage.getByLabel('Correo electrónico',{exact:true}).fill(qaOtherEmail);
  await otherPage.getByLabel('Contraseña',{exact:true}).fill(password);
  const otherLogin=otherPage.waitForResponse(r=>r.request().method()==='POST'&&Boolean(r.request().headers()['next-action'])&&new URL(r.url()).pathname==='/login');
  await otherPage.getByRole('button',{name:'Iniciar sesión',exact:true}).click();
  assert.equal((await otherLogin).status(),200);
  await otherPage.waitForURL(u=>origins.has(u.origin)&&u.pathname===qaPath,{timeout:20000});
  const otherIdentity=await otherContext.request.get(origin+'/api/auth/session',{maxRedirects:0});
  assert.equal(otherIdentity.status(),200);
  const otherUser=(await otherIdentity.json()).user;
  assert.equal(otherUser.id,qaOtherId);assert.equal(otherUser.role,'ADMIN');
  assert.equal((await session()).user.id,qaId);
  await otherPage.getByRole('heading',{name:'Evaluación de roleplay',exact:true}).waitFor({state:'visible'});
  // This admin was provisioned after submission. Opening the real inbox must
  // reconcile the current audited review milestone before either QA commits.
  await otherPage.getByRole('button',{name:'Notificaciones',exact:true}).click();
  const otherInbox=otherPage.getByRole('region',{name:'Notificaciones recientes',exact:true});
  await otherInbox.getByText('Roleplay pendiente de revisión',{exact:true}).waitFor({state:'visible'});
  await otherPage.keyboard.press('Escape');
  await otherInbox.waitFor({state:'hidden'});
  const otherForm=otherPage.locator('form').filter({has:otherPage.locator('input[name="protocolScore"]')});
  markQa('refill-valid-forms');
  await Promise.all([fillQaForm(true,qaForm),fillQaForm(true,otherForm)]);
  markQa('submit-concurrent-forms');
  await Promise.all([qaForm,otherForm].map(form=>form.getByRole('button',{name:'Enviar evaluación',exact:true}).click({timeout:15000})));
  assert.equal(await page.evaluate(()=>window.__ciQaFormSubmits),1,'Missing first native valid QA submit');
  assert.equal(await otherPage.evaluate(()=>window.__ciQaFormSubmits),1,'Missing second native valid QA submit');
  qaNativeSubmits+=2;
  markQa('await-concurrent-replies');
  const raceDeadline=Date.now()+25000;
  while(qaReplies<4&&Date.now()<raceDeadline)await delay(100);
  assert.equal(qaRequests,4);assert.equal(qaReplies,4);
  assert.deepEqual(qaRaceRequests.slice().sort(),[3,4]);
  assert.equal(qaRaceReleased,true);
  assert.deepEqual(qaStatuses,[200,200,200,200]);
  assert.deepEqual(qaOutcomes.slice(2).sort(),['conflict','expected-score']);
  console.log('CI administrative QA race: two independent valid requests released together; one success and one conflict.');
  markQa('await-committed-database');
  await qaBarrier(4);
  markQa('reload-evaluated-primary');
  await page.reload({waitUntil:'domcontentloaded'});
  await heading('Ya evaluado');
  await page.getByText('86.5%',{exact:true}).waitFor({state:'visible'});
  await page.getByText('Revisión registrada.',{exact:true}).waitFor({state:'visible'});
  await page.getByText('CI synthetic QA: independent opening review.',{exact:true}).waitFor({state:'visible'});
  assert.equal(await page.getByRole('button',{name:'Enviar evaluación',exact:true}).count(),0);
  markQa('reload-evaluated-secondary');
  await otherPage.reload({waitUntil:'domcontentloaded'});
  await otherPage.getByRole('heading',{name:'Ya evaluado',exact:true}).waitFor({state:'visible'});
  await otherPage.getByText('86.5%',{exact:true}).waitFor({state:'visible'});
  await otherPage.getByText('Revisión registrada.',{exact:true}).waitFor({state:'visible'});
  assert.equal(await otherPage.getByRole('button',{name:'Enviar evaluación',exact:true}).count(),0);
  // Two already-submitted, opening-exempt synthetic cases. The second
  // admin has one previous race attempt and two remaining quota slots.
  async function verifyNonpassing({id,critical,total,dimension,ordinal,outcome}){
    const route='/admin/roleplays/'+id;
    markQa(critical?'prepare-critical-score':'prepare-low-score');
    await otherPage.goto(origin+route,{waitUntil:'domcontentloaded'});
    await otherPage.getByRole('heading',{name:'Evaluación de roleplay',exact:true}).waitFor({state:'visible'});
    const form=otherPage.locator('form').filter({has:otherPage.locator('input[name="protocolScore"]')});
    assert.equal(await form.locator('input[name="opening_clarity"]').count(),0);
    for(const field of Object.keys(qaDimensions))await form.locator('input[name="'+field+'"]').fill(String(dimension));
    if(critical)await form.locator('input[name="criticalError"]').check();
    const comment=critical?'CI synthetic QA: critical error.':'CI synthetic QA: below threshold.';
    await form.locator('textarea[name="comments"]').fill(comment);
    await form.getByText(total.toFixed(2)+'%',{exact:true}).waitFor({state:'visible'});
    const payload=await form.evaluate((form,keys)=>{
      const fd=new FormData(form);
      return {valid:form.checkValidity(),fields:Object.fromEntries(keys.map(key=>[key,fd.getAll(key)]))};
    },['sessionId',...Object.keys(qaDimensions),'criticalError','comments']);
    const expected={sessionId:[id],...Object.fromEntries(Object.keys(qaDimensions).map(key=>[key,[String(dimension)]])),criticalError:critical?['on']:[],comments:[comment]};
    assert.equal(payload.valid,true);
    assert.ok(JSON.stringify(payload.fields)===JSON.stringify(expected),'Nonpassing native form mismatch');
    await form.evaluate(form=>{
      window.__ciQaFormSubmits=0;
      form.addEventListener('submit',event=>{
        if(event.target===form&&event.submitter?.type==='submit')window.__ciQaFormSubmits++;
      },{capture:true,once:true});
    });
    markQa(critical?'submit-critical-score':'submit-low-score');
    await form.getByRole('button',{name:'Enviar evaluación',exact:true}).click({timeout:15000});
    assert.equal(await otherPage.evaluate(()=>window.__ciQaFormSubmits),1);
    qaNativeSubmits++;
    await awaitQaReply(ordinal,outcome);
    await otherPage.reload({waitUntil:'domcontentloaded'});
    await otherPage.getByRole('heading',{name:'Ya evaluado',exact:true}).waitFor({state:'visible'});
    await otherPage.getByText(total.toFixed(1)+'%',{exact:true}).waitFor({state:'visible'});
    await otherPage.getByText('Advertencia / Coaching',{exact:true}).waitFor({state:'visible'});
    assert.equal(await otherPage.getByText('Error crítico detectado',{exact:true}).count(),critical?1:0);
    assert.equal(await otherPage.getByRole('button',{name:'Enviar evaluación',exact:true}).count(),0);
  }
  await verifyNonpassing({id:lowSession,critical:false,total:50,dimension:5,ordinal:5,outcome:'low-score'});
  await verifyNonpassing({id:criticalSession,critical:true,total:0,dimension:10,ordinal:6,outcome:'critical-score'});
  console.log('CI administrative QA nonpassing: low score and critical error persisted; both panels evaluated.');
  // Additional GET navigations retain every earlier error and never retry
  // an evaluation. Final SQL checks also cover ordinary notification refresh.
  for(const {id,score,surface} of [
    {id:ownSession,score:'86.5%',surface:'approved'},
    {id:lowSession,score:'50.0%',surface:'low'},
    {id:criticalSession,score:'0.0%',surface:'critical'},
  ]){
    markQa('hydration-revisit-'+surface);
    const navigation=await otherPage.goto(origin+'/admin/roleplays/'+id,{waitUntil:'load',timeout:15000});
    assert.equal(navigation?.status(),200);
    await otherPage.getByRole('heading',{name:'Ya evaluado',exact:true}).waitFor({state:'visible'});
    await otherPage.getByText(score,{exact:true}).waitFor({state:'visible'});
    assert.equal(await otherPage.getByRole('button',{name:'Enviar evaluación',exact:true}).count(),0);
    await otherPage.getByRole('button',{name:'Modo oscuro',exact:true}).click();
    await otherPage.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
    await otherPage.getByRole('button',{name:'Modo claro',exact:true}).click();
    await otherPage.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  }
  assert.equal(qaRequests,6);
  assert.equal(qaReplies,6);
  console.log('CI administrative QA hydration: three evaluated routes revisited, client theme interaction verified, no extra evaluation requests.');
  markQa('await-nonpassing-database');
  await qaBarrier(5);
  markQa('close-secondary-context');
  await closeSecondaryFiberProbe();
  await otherContext.close();
  assert.equal(openingSigns,1);assert.equal(openingUploads,1);assert.equal(openingReadSigns,1);assert.equal(openingReads,1);
  assert.equal(uploadSigns,1);assert.equal(uploads,1);assert.equal(confirmationSigns,1);
  assert.equal(signIns,6);
  console.log('CI administrative QA: real admin login, opening and MP3 playback, incomplete rubric rejected, independent review and weighted result persisted.');
  assert.equal(qaNativeSubmits,6);
  assert.equal(negativeFeedbackVisible,true,'The rubric rejection must also be visible to the administrator');
  assert.equal(unexpected,0);
  markQa('close-primary-context');
  await closePrimaryFiberProbe();
  await context.close();
  // Check after both contexts close, so a late exception cannot escape.
  assert.equal(errors.length,0,'Uncaught browser exceptions: '+JSON.stringify(errors.slice(0,10)));
  console.log('CI private Chromium: hydration, real Server Actions, wrong credentials, portal denial, Auth.js session, RBAC and cookie removal verified.');
}catch(error){
  // Log the stage before browser cleanup, which itself may block. Do not
  // print raw form contents, provider errors or authentication data.
  console.error('CI private browser failure: stage='+qaStage+' category='+ (error?.name==='AssertionError'?'AssertionError':error?.name==='TimeoutError'?'TimeoutError':'Error'));
  throw error;
}finally{
  if(browser)await browser.close();
  fixture.closeAllConnections();
  await new Promise(resolve=>fixture.close(resolve));
}
