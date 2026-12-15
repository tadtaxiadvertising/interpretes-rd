import { expect, test } from '@playwright/test';

const key='interpretes-rd:audio-studio:recovery:v1';
test('preserves paused edits on resume, restores after reload and validates local WAV handoff', async ({page,context},testInfo)=>{
  const blocked:string[]=[];
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin==='http://127.0.0.1:4178') return route.continue();
    blocked.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await page.goto('/recovery.html');
  const backup=page.getByRole('status',{name:'Respaldo'});
  const title=page.getByRole('textbox',{name:'Título'});
  const read=()=>page.evaluate(k=>localStorage.getItem(k),key);
  expect(await read()).toBeNull();
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(backup).toContainText('Respaldo local actualizado');
  await page.getByRole('button',{name:'Pausar respaldo'}).click();
  const paused=await read();
  await title.fill('Cliente revisado');
  await page.getByRole('button',{name:'Confirmar cortes sintéticos'}).click();
  expect(await read()).toBe(paused);
  await page.getByRole('button',{name:'Reanudar respaldo'}).click();
  await page.getByRole('button',{name:'Actualizar respaldo'}).click();
  await expect(backup).toContainText('Respaldo local actualizado');
  expect(await read()).toContain('Cliente revisado');
  await page.reload();
  await expect(title).toHaveValue('Cliente');
  await page.getByRole('button',{name:'Recuperar respaldo'}).click();
  await expect(title).toHaveValue('Cliente revisado');
  await expect(page.getByRole('status',{name:'Confirmaciones'})).toHaveText('2/2');
  await page.getByRole('button',{name:'Preparar y verificar WAV'}).click();
  const output=page.getByLabel('Informe');
  await expect(output).toContainText('"consumed":true');
  const report=JSON.parse((await output.textContent())!);
  expect(report.titles).toEqual(['Cliente revisado','Hispanohablante']);
  expect(report.languages).toEqual(['en','es']);
  expect(report.sizes).toEqual([32044,32044]);
  expect(report.bytes).toBe(report.planned);
  expect(report.hashes).toBe(true);
  expect(report.rejected).toBe(true);
  expect(blocked).toHaveLength(0);
  await testInfo.attach('studio-recovery-handoff.json',{body:JSON.stringify({...report,blockedExternalRequests:blocked.length},null,2),contentType:'application/json'});
});

test('refuses resuming a paused backup changed in another real browser tab',async({page,context})=>{
  await page.goto('/recovery.html');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.getByRole('button',{name:'Pausar respaldo'}).click();
  await page.getByRole('textbox',{name:'Título'}).fill('Edición actual');
  const other=await context.newPage();
  await other.goto('/recovery.html');
  await other.evaluate(k=>localStorage.setItem(k,'other-tab-snapshot'),key);
  await page.getByRole('button',{name:'Reanudar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('el respaldo cambió');
  await expect(page.getByRole('textbox',{name:'Título'})).toHaveValue('Edición actual');
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('other-tab-snapshot');
  await other.close();
});


test('exclusive recovery prototype permits only one of two competing snapshots', async ({page,context})=>{
  await page.goto('/recovery.html');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await page.waitForFunction(()=>typeof window.commitExclusiveRecovery==='function');
    await other.waitForFunction(()=>typeof window.commitExclusiveRecovery==='function');
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBeNull();
    const results=await Promise.all([
      page.evaluate(()=>window.commitExclusiveRecovery(null,'snapshot-a')),
      other.evaluate(()=>window.commitExclusiveRecovery(null,'snapshot-b')),
    ]);
    expect(results.filter(result=>result.status==='saved')).toHaveLength(1);
    const winner=results[0].status==='saved'?'snapshot-a':'snapshot-b';
    const loser=results.find(result=>result.status!=='saved');
    expect(['busy','changed']).toContain(loser?.status);
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(winner);
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(winner);
    expect(await other.evaluate(()=>window.commitExclusiveRecovery(null,null))).toEqual({status:'changed',current:winner});
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(winner);
  } finally { await other.close(); }
});

test('exclusive recovery prototype refuses writes and deletion during another tab lock', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.commitExclusiveRecovery==='function');
  expect(await page.evaluate(()=>window.commitExclusiveRecovery(null,'original'))).toEqual({status:'saved'});
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>typeof window.commitExclusiveRecovery==='function');
    await other.evaluate(()=>new Promise<void>((resolve,reject)=>{
      // Hold until this isolated tab closes; do not rely on timing sleeps.
      void navigator.locks.request(window.recoveryLockName,{mode:'exclusive'},lock=>{
        if(!lock) throw new Error('Expected exclusive lock');
        resolve();
        return new Promise<void>(()=>{});
      }).catch(reject);
    }));
    expect(await page.evaluate(()=>window.commitExclusiveRecovery('original','replacement'))).toEqual({status:'busy'});
    expect(await page.evaluate(()=>window.commitExclusiveRecovery('original',null))).toEqual({status:'busy'});
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('original');
  } finally { await other.close(); }
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await navigator.locks.query();
    return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
  })).toBe(false);
  expect(await page.evaluate(()=>window.commitExclusiveRecovery('original','after-close'))).toEqual({status:'saved'});
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('after-close');
});

test('exclusive recovery prototype never falls back to an unprotected mutation', async ({page})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.commitExclusiveRecovery==='function');
  expect(await page.evaluate(()=>window.commitExclusiveRecovery(null,'unsupported-write',null))).toEqual({status:'unsupported'});
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBeNull();
});


test('session recovery lease preserves synchronous writes and invalidates a released handle', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
    expect(await page.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
    expect(await page.evaluate(()=>window.commitLeasedRecovery(null,'editor-draft'))).toEqual({status:'saved'});
    expect(await other.evaluate(()=>window.beginRecoveryLease())).toBe('busy');
    expect(await other.evaluate(()=>window.commitExclusiveRecovery('editor-draft',null))).toEqual({status:'busy'});
    expect(await page.evaluate(()=>window.commitLeasedRecovery('editor-draft','latest-draft'))).toEqual({status:'saved'});
    expect(await page.evaluate(()=>window.commitLeasedRecovery('editor-draft',null))).toEqual({status:'changed',current:'latest-draft'});
    await page.evaluate(()=>window.releaseRecoveryLease());
    await page.evaluate(()=>window.releaseRecoveryLease());
    expect(await other.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
    expect(await page.evaluate(()=>window.commitLeasedRecovery('latest-draft',null))).toEqual({status:'released'});
    expect(await other.evaluate(()=>window.commitLeasedRecovery('latest-draft','next-draft'))).toEqual({status:'saved'});
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('next-draft');
  } finally {
    await page.evaluate(()=>window.releaseRecoveryLease());
    await other.close();
  }
});

test('session recovery lease is released by closing the owning tab', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
  const owner=await context.newPage();
  try {
    await owner.goto('/recovery.html');
    await owner.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
    expect(await owner.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
    expect(await owner.evaluate(()=>window.commitLeasedRecovery(null,'before-close'))).toEqual({status:'saved'});
    expect(await page.evaluate(()=>window.beginRecoveryLease())).toBe('busy');
  } finally { await owner.close(); }
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await navigator.locks.query();
    return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
  })).toBe(false);
  expect(await page.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
  expect(await page.evaluate(()=>window.commitLeasedRecovery('before-close','after-close'))).toEqual({status:'saved'});
  await page.evaluate(()=>window.releaseRecoveryLease());
});

test('session recovery lease never enables synchronous writes without lock support', async ({page})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
  expect(await page.evaluate(()=>window.beginRecoveryLease(true))).toBe('unsupported');
  expect(await page.evaluate(()=>window.commitLeasedRecovery(null,'unprotected'))).toEqual({status:'released'});
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBeNull();
});


test('cancelling an active recovery lease invalidates writes and frees the lock for another tab', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.cancelRecoveryLease==='function');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>typeof window.beginRecoveryLease==='function');
    expect(await page.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
    expect(await page.evaluate(()=>window.commitLeasedRecovery(null,'preserved'))).toEqual({status:'saved'});
    expect(await other.evaluate(()=>window.beginRecoveryLease())).toBe('busy');
    expect(await page.evaluate(()=>{
      window.cancelRecoveryLease();
      return window.commitLeasedRecovery('preserved',null);
    })).toEqual({status:'released'});
    await page.evaluate(()=>window.releaseRecoveryLease());
    expect(await other.evaluate(()=>window.beginRecoveryLease())).toBe('acquired');
    expect(await other.evaluate(()=>window.commitLeasedRecovery('preserved','next'))).toEqual({status:'saved'});
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('next');
  } finally {
    await page.evaluate(()=>window.releaseRecoveryLease());
    await other.close();
  }
});


test('experimental recovery session preserves final synchronous save and releases on navigation', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>Boolean(window.recoverySession));
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await page.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.recoverySession.commit(null,'initial'))).toEqual({status:'saved'});
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    expect(await page.evaluate(()=>window.recoverySession.commit('initial','final'))).toEqual({status:'saved'});
    await page.goto('/recovery.html?navigation=next');
    await page.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await page.evaluate(()=>window.recoverySession.commit('final',null))).toEqual({status:'released'});
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe('final');
    expect(await other.evaluate(()=>window.recoverySession.commit('final','next'))).toEqual({status:'saved'});
  } finally {
    await page.evaluate(()=>window.recoverySession.stop());
    await other.close();
  }
});


test('leased autosave preserves the real hook draft across pause and competing tabs', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  const status=page.getByRole('status',{name:'Respaldo'});
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(status).toContainText('Respaldo local actualizado');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html?exclusive=1');
    await other.getByRole('button',{name:'Recuperar respaldo'}).click();
    await expect(other.getByRole('status',{name:'Reserva experimental'})).toHaveText('Reserva no disponible: busy');
    await page.getByRole('textbox',{name:'Título'}).fill('Edición protegida');
    await page.getByRole('button',{name:'Pausar respaldo'}).click();
    await expect(status).toContainText('respaldo actualizado');
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    await other.getByRole('button',{name:'Recuperar respaldo'}).click();
    await expect(other.getByRole('textbox',{name:'Título'})).toHaveValue('Edición protegida');
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
    await page.getByRole('button',{name:'Reanudar respaldo'}).click();
    await expect(page.getByRole('status',{name:'Reserva experimental'})).toHaveText('Reserva no disponible: busy');
    await other.getByRole('textbox',{name:'Título'}).fill('Último cambio protegido');
    await other.reload();
    await expect(other.getByRole('button',{name:'Recuperar respaldo'})).toBeVisible();
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    await other.getByRole('button',{name:'Recuperar respaldo'}).click();
    await expect(other.getByRole('textbox',{name:'Título'})).toHaveValue('Último cambio protegido');
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  } finally { await other.close(); }
});


test('leased recovery deletion respects ownership and explicit confirmation', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html?exclusive=1');
    await other.getByRole('button',{name:'Eliminar respaldo experimental'}).click();
    await expect(other.getByRole('status',{name:'Reserva experimental'})).toHaveText('Reserva no disponible: busy');
    const raw=await page.evaluate(k=>localStorage.getItem(k),key);
    page.once('dialog',dialog=>dialog.dismiss());
    await page.getByRole('button',{name:'Eliminar respaldo experimental'}).click();
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(raw);
    await expect(page.getByRole('button',{name:'Pausar respaldo'})).toBeVisible();
    await other.getByRole('button',{name:'Eliminar respaldo experimental'}).click();
    await expect(other.getByRole('status',{name:'Reserva experimental'})).toHaveText('Reserva no disponible: busy');
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'Eliminar respaldo experimental'}).click();
    await expect(page.getByRole('status',{name:'Respaldo'})).toHaveText('Respaldo local eliminado.');
    await expect(page.getByRole('textbox',{name:'Título'})).toHaveValue('Cliente');
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBeNull();
    await other.getByRole('button',{name:'Activar respaldo'}).click();
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  } finally { await other.close(); }
});

test('leased source change preserves the previous recording backup and releases ownership', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.getByRole('textbox',{name:'Título'}).fill('Última edición anterior');
  await page.getByRole('button',{name:'Cambiar grabación sintética'}).click();
  await expect(page.getByRole('status',{name:'Reserva experimental'})).toHaveText('Grabación cambiada; respaldo anterior conservado.');
  const previous=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(previous).toContain('Última edición anterior');
  await expect(page.getByRole('textbox',{name:'Título'})).toHaveValue('Cliente');
  await page.getByRole('button',{name:'Recuperar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('otra grabación');
  await expect(page.getByRole('button',{name:'Recuperar respaldo'})).toBeEnabled();
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await navigator.locks.query();
    return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
  })).toBe(false);
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(previous);
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html?exclusive=1');
    await other.getByRole('button',{name:'Recuperar respaldo'}).click();
    await expect(other.getByRole('textbox',{name:'Título'})).toHaveValue('Última edición anterior');
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  } finally { await other.close(); }
});


test('leased document lifecycle pauses on simulated cached exit and explicitly resumes unchanged backup', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.getByRole('textbox',{name:'Título'}).fill('Guardado antes de salir');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Guardado pausado al salir');
  await expect(page.getByRole('button',{name:'Reanudar respaldo'})).toBeVisible();
  const before=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(before).toContain('Guardado antes de salir');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.getByRole('textbox',{name:'Título'}).fill('Edición al regresar');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html?exclusive=1');
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(before);
    await page.getByRole('button',{name:'Reanudar respaldo'}).click();
    await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toContain('Edición al regresar');
  } finally { await other.close(); }
});

test('leased document lifecycle refuses resume after another tab updates a cached backup', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.getByRole('button',{name:'Reanudar respaldo'})).toBeVisible();
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html?exclusive=1');
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    await other.getByRole('button',{name:'Recuperar respaldo'}).click();
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
    await other.getByRole('textbox',{name:'Título'}).fill('Respaldo de la otra pestaña');
    await other.getByRole('button',{name:'Pausar respaldo'}).click();
    await expect(other.getByRole('status',{name:'Respaldo'})).toContainText('respaldo actualizado');
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    const competing=await other.evaluate(k=>localStorage.getItem(k),key);
    expect(competing).toContain('Respaldo de la otra pestaña');
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await page.getByRole('textbox',{name:'Título'}).fill('Edición sin sobrescribir');
    await page.getByRole('button',{name:'Reanudar respaldo'}).click();
    await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('el respaldo cambió');
    await expect(page.getByRole('textbox',{name:'Título'})).toHaveValue('Edición sin sobrescribir');
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(competing);
  } finally { await other.close(); }
});


test('lease-bound production receipts persist while owned and reject a later acquisition', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.getByRole('textbox',{name:'Título'}).fill('Proyecto de asignación');
  await page.getByRole('button',{name:'Pausar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('respaldo actualizado');
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await navigator.locks.query();
    return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
  })).toBe(false);
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await page.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.trackLeasedProduction('receipt-first','d3'.repeat(32)))).toBe(true);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('receipt-first','unconfirmed'))).toBe('saved');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('receipt-first','created'))).toBe('saved');
    const confirmed=await page.evaluate(k=>localStorage.getItem(k),key);
    expect(confirmed).toContain('Proyecto de asignación');
    expect(confirmed).toContain('"status":"created"');
    expect(await page.evaluate(()=>window.trackLeasedProduction('receipt-stale','d4'.repeat(32)))).toBe(true);
    await page.evaluate(()=>window.recoverySession.stop());
    expect(await page.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('receipt-stale','created'))).toBe('backup-changed');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(confirmed);
  } finally {
    await page.evaluate(()=>window.recoverySession.stop());
    await other.close();
  }
});


test('lease handoff revokes editor access while recipient persists receipts under the same lock', async ({page,context})=>{
  await page.goto('/recovery.html?exclusive=1');
  await page.getByRole('button',{name:'Activar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('Respaldo local actualizado');
  await page.getByRole('textbox',{name:'Título'}).fill('Proyecto transferido');
  await page.getByRole('button',{name:'Pausar respaldo'}).click();
  await expect(page.getByRole('status',{name:'Respaldo'})).toContainText('respaldo actualizado');
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await navigator.locks.query();
    return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
  })).toBe(false);
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await page.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.handoffLeasedProduction('handoff-receipt','d5'.repeat(32)))).toBe(true);
    expect(await page.evaluate(()=>window.handoffLeasedProduction('duplicate-handoff','d6'.repeat(32)))).toBe(false);
    expect(await page.evaluate(()=>window.recoverySession.commit(null,'stale editor'))).toEqual({status:'released'});
    await page.evaluate(()=>window.recoverySession.stop());
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('handoff-receipt','unconfirmed'))).toBe('saved');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('handoff-receipt','created'))).toBe('saved');
    const confirmed=await page.evaluate(k=>localStorage.getItem(k),key);
    expect(confirmed).toContain('Proyecto transferido');
    expect(confirmed).toContain('"status":"created"');
    await page.evaluate(()=>window.releaseLeasedRecipient());
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(confirmed);
    await other.evaluate(()=>window.recoverySession.stop());
  } finally {
    await page.evaluate(()=>window.releaseLeasedRecipient());
    await page.evaluate(()=>window.recoverySession.stop());
    await other.close();
  }
});


for (const exit of ['unmount','pagehide'] as const) {
  test('verified assignment form owns and releases the transferred lease on '+exit, async ({page,context})=>{
    await page.goto('/recovery.html');
    await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
    await page.evaluate(()=>window.mountLeasedAssignment());
    const navigation=page.getByRole('navigation',{name:'Etapas de asignación'});
    await expect(navigation.getByText('Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.',{exact:true})).toBeVisible();
    await expect(page.locator('#roleplay-assignment-package')).toBeHidden();
    await navigation.getByRole('button',{name:'Vista completa de asignación'}).click();
    await expect(page.locator('#roleplay-assignment-package')).toBeVisible();
    await expect(page.getByText('Paquete de Audio Studio verificado. Selecciona el destinatario y revisa los escenarios antes de crear.',{exact:true})).toBeVisible();
    const other=await context.newPage();
    try {
      await other.goto('/recovery.html');
      await other.waitForFunction(()=>Boolean(window.recoverySession));
      expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
      expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','unconfirmed'))).toBe('saved');
      const preserved=await page.evaluate(k=>localStorage.getItem(k),key);
      expect(preserved).toContain('"status":"unconfirmed"');
      if(exit==='unmount'){
        await page.evaluate(()=>window.leaveLeasedAssignment());
        await expect(page.getByRole('heading',{name:'Prueba aislada de recuperación'})).toBeVisible();
      } else {
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
      }
      await expect.poll(()=>other.evaluate(async()=>{
        const state=await navigator.locks.query();
        return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
      })).toBe(false);
      expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
      expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','created'))).toBe('backup-changed');
      expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(preserved);
      await other.evaluate(()=>window.recoverySession.stop());
    } finally { await other.close(); }
  });
}


test('a damaged protected import releases the unclaimed reservation without changing the backup', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
  await page.evaluate(()=>window.mountLeasedAssignment(true));
  await expect(page.getByText(/SHA-256 no coincide/)).toBeVisible();
  await expect(page.getByRole('region',{name:'Recuperación de transferencia de Audio Studio'})).toBeVisible();
  const backup=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(backup).toContain('Cliente');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','created'))).toBe('backup-changed');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(backup);
    await other.evaluate(()=>window.recoverySession.stop());
  } finally { await other.close(); }
});


test('editing a verified assignment releases its reservation without crediting the changed draft', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
  await page.evaluate(()=>window.mountLeasedAssignment());
  const navigation=page.getByRole('navigation',{name:'Etapas de asignación'});
  await expect(navigation.getByText('Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.')).toBeVisible();
  await navigation.getByRole('button',{name:'Vista completa de asignación'}).click();
  await page.getByLabel('Buscar intérprete').fill('interprete de prueba');
  await page.getByRole('button',{name:'Seleccionar a Intérprete de prueba'}).click();
  const backup=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(backup).toContain('Cliente');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    await page.getByRole('button',{name:'Añadir escenario',exact:true}).click();
    await expect(page.getByText('El borrador ya no corresponde al paquete verificado.',{exact:false})).toBeVisible();
    await expect(page.getByRole('heading',{name:/^Escenarios \(3\//})).toBeVisible();
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','created'))).toBe('backup-changed');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(backup);
    await other.evaluate(()=>window.recoverySession.stop());
  } finally { await other.close(); }
});


test('a protected transfer expiring during verification cannot be accepted or credited', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
  await page.evaluate(()=>window.mountLeasedAssignment(false,true));
  await page.waitForFunction(()=>typeof window.finishLeasedVerification==='function');
  const backup=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(backup).toContain('Cliente');
  const now=await page.evaluate(()=>Date.now());
  await page.clock.setFixedTime(now+300001);
  await page.evaluate(()=>window.finishLeasedVerification?.());
  await expect(page.getByText('La reserva exclusiva caducó o fue sustituida durante la verificación.',{exact:false})).toBeVisible();
  await expect(page.getByRole('region',{name:'Recuperación de transferencia de Audio Studio'})).toBeVisible();
  await expect(page.getByText('Paquete de Audio Studio verificado.',{exact:false})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Resumen de asignación'})).toContainText('0 de 1');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','created'))).toBe('backup-changed');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(backup);
    await other.evaluate(()=>window.recoverySession.stop());
  } finally { await other.close(); }
});


test('a conventional writer changing a protected assignment backup revokes receipt persistence and releases the lock', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
  await page.evaluate(()=>window.mountLeasedAssignment());
  const navigation=page.getByRole('navigation',{name:'Etapas de asignación'});
  await expect(navigation.getByText('Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.')).toBeVisible();
  expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','unconfirmed'))).toBe('saved');
  const original=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(original).toContain('"status":"unconfirmed"');
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    const updated=await other.evaluate(({key,original})=>{
      const draft=JSON.parse(original!);
      draft.draft.segments[0].title='Edición convencional posterior';
      const next=JSON.stringify(draft);
      if(window.commitLegacyRecovery(original,next).status!=='saved')throw new Error('Conventional write failed');
      return localStorage.getItem(key);
    },{key,original});
    expect(updated).toContain('Edición convencional posterior');
    await expect(page.getByText('No se pudo actualizar el respaldo local del intento de producción.',{exact:false})).toBeVisible();
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','created'))).toBe('backup-changed');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(updated);
    await other.evaluate(()=>window.recoverySession.stop());
  } finally { await other.close(); }
});


test('explicit isolated recovery import is independent of later conventional writes and deletion', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.seedMigrationFixture==='function');
  const original=await page.evaluate(()=>window.seedMigrationFixture());
  const draft=JSON.parse(original).draft;
  const source={size:draft.sourceSizeBytes,fingerprint:draft.sourceSampleSha256,duration:draft.sourceDurationSeconds};
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>typeof window.importLegacyRecoveryCandidate==='function');
    const attempts=await Promise.all([
      page.evaluate(({original,source})=>window.importLegacyRecoveryCandidate(original,source),{original,source}),
      other.evaluate(({original,source})=>window.importLegacyRecoveryCandidate(original,source),{original,source}),
    ]);
    expect(attempts.filter(result=>result.status==='copied')).toHaveLength(1);
    expect(attempts.some(result=>result.status==='busy'||result.status==='occupied')).toBe(true);
    const isolated=await page.evaluate(()=>localStorage.getItem(window.migrationCandidateKey));
    expect(isolated).toBeTruthy();
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe(original);
    const changed=await other.evaluate(original=>{
      const parsed=JSON.parse(original);
      parsed.draft.segments[0].title='Edición desde versión anterior';
      const next=JSON.stringify(parsed);
      if(window.commitLegacyRecovery(original,next).status!=='saved')throw new Error('Legacy write failed');
      return next;
    },original);
    expect(await page.evaluate(()=>localStorage.getItem(window.migrationCandidateKey))).toBe(isolated);
    expect(await other.evaluate(({changed,source})=>window.importLegacyRecoveryCandidate(changed,source),{changed,source})).toEqual({status:'occupied'});
    expect(await other.evaluate(changed=>window.commitLegacyRecovery(changed,null),changed)).toEqual({status:'saved'});
    expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBeNull();
    expect(await page.evaluate(()=>localStorage.getItem(window.migrationCandidateKey))).toBe(isolated);
  } finally { await other.close(); }
});


test('isolated session and migration contend for the same lock without mutating legacy recovery', async ({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>Boolean(window.candidateSession));
  const original=await page.evaluate(()=>window.seedMigrationFixture());
  const draft=JSON.parse(original).draft;
  const source={size:draft.sourceSizeBytes,fingerprint:draft.sourceSampleSha256,duration:draft.sourceDurationSeconds};
  const other=await context.newPage();
  try {
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.candidateSession));
    expect(await page.evaluate(()=>window.candidateSession.begin())).toBe('acquired');
    expect(await other.evaluate(()=>window.candidateSession.begin())).toBe('busy');
    expect(await other.evaluate(({original,source})=>window.importLegacyRecoveryCandidate(original,source),{original,source})).toEqual({status:'busy'});
    await page.evaluate(()=>window.candidateSession.stop());
    expect(await other.evaluate(({original,source})=>window.importLegacyRecoveryCandidate(original,source),{original,source})).toEqual({status:'copied'});
    const isolated=await page.evaluate(()=>window.readRecoveryCandidate());
    expect(isolated).toBeTruthy();
    expect(await page.evaluate(()=>window.candidateSession.begin())).toBe('acquired');
    const changed=await page.evaluate(isolated=>{
      const next=JSON.parse(isolated!);
      next.draft.segments[0].title='Edición aislada';
      const raw=JSON.stringify(next);
      if(window.candidateSession.commit(isolated,raw).status!=='saved')throw new Error('Candidate write failed');
      return raw;
    },isolated);
    expect(await other.evaluate(()=>window.candidateSession.begin())).toBe('busy');
    expect(await other.evaluate(()=>window.readRecoveryCandidate())).toBe(changed);
    expect(await other.evaluate(original=>window.commitLegacyRecovery(original,null),original)).toEqual({status:'saved'});
    expect(await page.evaluate(()=>window.readRecoveryCandidate())).toBe(changed);
    await page.evaluate(()=>window.candidateSession.stop());
    expect(await other.evaluate(()=>window.candidateSession.begin())).toBe('acquired');
    expect(await other.evaluate(changed=>window.candidateSession.commit(changed,null),changed)).toEqual({status:'saved'});
    expect(await page.evaluate(()=>window.readRecoveryCandidate())).toBeNull();
    await other.evaluate(()=>window.candidateSession.stop());
  } finally {await page.evaluate(()=>window.candidateSession.stop());await other.close();}
});


test('StrictMode mount replay preserves a protected transfer until verification and releases it on browser navigation',async({page,context})=>{
  await page.goto('/recovery.html');
  await page.waitForFunction(()=>typeof window.mountLeasedAssignment==='function');
  await page.evaluate(()=>window.mountLeasedAssignment(false,true,true));
  await page.waitForFunction(()=>typeof window.finishLeasedVerification==='function');
  const original=await page.evaluate(k=>localStorage.getItem(k),key);
  expect(original).toContain('Cliente');
  const other=await context.newPage();
  try{
    await other.goto('/recovery.html');
    await other.waitForFunction(()=>Boolean(window.recoverySession));
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    await page.evaluate(()=>window.finishLeasedVerification?.());
    const navigation=page.getByRole('navigation',{name:'Etapas de asignación'});
    await expect(navigation.getByText('Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.',{exact:true})).toBeVisible();
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
    expect(await page.evaluate(()=>window.advanceLeasedProduction('synthetic-owned-form','unconfirmed'))).toBe('saved');
    const preserved=await page.evaluate(k=>localStorage.getItem(k),key);
    expect(preserved).toContain('"status":"unconfirmed"');
    // Real document navigation, not a synthetic pagehide or fixture unmount.
    await page.goto('/recovery.html?returned=1');
    await page.waitForFunction(()=>Boolean(window.recoverySession));
    await expect.poll(()=>other.evaluate(async()=>{
      const state=await navigator.locks.query();
      return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
    })).toBe(false);
    expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
    expect(await other.evaluate(k=>localStorage.getItem(k),key)).toBe(preserved);
    await other.evaluate(()=>window.recoverySession.stop());
  }finally{await other.close();}
});
