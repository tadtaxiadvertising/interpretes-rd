// Runs only inside the disposable browser container, after the joint smoke.
// Real Chromium, real compiled frontend, real Auth.js credentials provider.
// Supabase Auth is represented only by a fail-closed local HTTP fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

assert.equal(process.env.CI,'true');
assert.equal(process.env.CI_PRIVATE_BROWSER,'true');
assert.ok(process.getuid()>0);
assert.ok(Object.values(networkInterfaces()).flat().every(x=>x.internal));
const origin='http://127.0.0.1:3000';
const origins=new Set([origin,'http://localhost:3000']);
const email='ci-browser@example.test';
const password='Synthetic-Auth-Compatibility-2026!';
const anon='ci-synthetic-anon-key';
const service='ci-synthetic-browser-service-key';
let signIns=0,adminReads=0,unexpected=0;
const fixture=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1:18081');
    res.setHeader('content-type','application/json');
    if(req.method==='POST'&&url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password'){
      assert.equal(req.headers.apikey,anon);
      let body='';
      for await(const chunk of req){body+=chunk.toString();assert.ok(body.length<8192);}
      const data=JSON.parse(body);
      assert.equal(data.email,email);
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
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
  // Defence in depth in addition to network-none. No external browser traffic.
  await context.route('**/*',route=>{
    const target=new URL(route.request().url());
    return origins.has(target.origin)?route.continue():route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',()=>errors.push('PAGE_ERROR'));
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
  async function login(value){
    await page.getByLabel('Correo electrónico',{exact:true}).fill(email);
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
  await context.clearCookies();
  assert.equal(await protectedStatus(),401);
  assert.ok(!(await session())?.user?.id);
  assert.equal(signIns,3);
  assert.equal(adminReads,1);
  assert.equal(unexpected,0);
  assert.equal(errors.length,0);
  await context.close();
  console.log('CI private Chromium: hydration, real Server Actions, wrong credentials, portal denial, Auth.js session, RBAC and cookie removal verified.');
}finally{
  if(browser)await browser.close();
  fixture.closeAllConnections();
  await new Promise(resolve=>fixture.close(resolve));
}
