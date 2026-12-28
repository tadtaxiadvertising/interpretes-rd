import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';

function wav() {
  const rate=8000, frames=rate*10;
  const bytes=Buffer.alloc(44+frames*2);
  bytes.write('RIFF',0); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(frames*2,40);
  return bytes;
}
const srt=Buffer.from([
  '1','00:00:00,000 --> 00:00:02,000','Speaker 1: PRIVATE_FIXTURE hello','',
  '2','00:00:03,000 --> 00:00:05,000','Speaker 2: PRIVATE_FIXTURE hola','',
  '3','00:00:06,000 --> 00:00:08,000','Speaker 3: PRIVATE_FIXTURE interpreting','',
].join('\n'));
test.describe('complete isolated editor',()=>{
  test.use({hasTouch:true,isMobile:true});
  const journeys=[
    {width:320,mode:'normal'},
    {width:390,mode:'normal'},
    {width:390,mode:'exclusive'},
    {width:390,mode:'exclusive-replacement'},
    {width:390,mode:'exclusive-keyed'},
    {width:390,mode:'candidate-keyed'},
    {width:390,mode:'expired'},
    {width:390,mode:'reload'},
    {width:390,mode:'keyed'},
    {width:390,mode:'keyed-reload'},
  ] as const;
  for(const {width,mode} of journeys){
    test(`classifies and transfers reviewed cuts at ${width}px (${mode})`,async({page,context},testInfo)=>{
      const candidateMode=mode==='candidate-keyed';
      const protectedKeyed=mode==='exclusive-keyed'||candidateMode;
      const keyedMode=mode==='keyed'||mode==='keyed-reload'||protectedKeyed;
      const requests:string[]=[];
      const publicationKeys:string[]=[];
      const receiptKeys:string[]=[];
      await context.route('**/*',async route=>{
        const request=route.request();
        const url=new URL(request.url());
        if(keyedMode&&url.origin==='http://127.0.0.1:4178'&&request.method()==='POST'){
          if(url.pathname==='/api/admin/roleplays'){
            publicationKeys.push(request.headers()['idempotency-key']??'');
            await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({success:false})});
            return;
          }
          if(url.pathname==='/api/admin/roleplays/creation-receipt'){
            receiptKeys.push(request.postDataJSON().requestKey);
            if(mode==='keyed-reload'&&receiptKeys.length===1){
              await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({success:false})});
              return;
            }
            const data=receiptKeys.length===1?{status:'NOT_FOUND'}:{
              status:'COMPLETED',createdCount:1,skippedCount:0,
              scenarioCount:receiptKeys.length===2?1:2,sessionIds:['synthetic-session-101'],
            };
            await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data})});
            return;
          }
        }
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')) return route.continue();
        requests.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      // Preserve the independent full-layout regression journeys.
      await page.addInitScript(()=>sessionStorage.setItem('studio-guided-view','full'));
      const exclusiveMode=mode==='exclusive'||mode==='exclusive-replacement'||protectedKeyed;
      await page.goto(candidateMode?'/editor.html?exclusive=candidate':exclusiveMode?'/editor.html?exclusive=1':'/editor.html');
      if(candidateMode) await page.evaluate(()=>localStorage.setItem('interpretes-rd:audio-studio:recovery:v1','legacy-before'));
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await expect(page.locator('#studio-transcript')).toBeVisible();
      await expect.poll(()=>page.locator('audio[controls]').first().evaluate(el=>(el as HTMLAudioElement).duration)).toBe(10);
      let previousBackup: string | null=null;
      if(exclusiveMode) {
        await page.getByRole('button',{name:'Activar guardado local',exact:true}).tap();
        await expect(page.getByRole('status',{name:'Estado del respaldo local'})).toContainText('Respaldo local actualizado');
        if(mode==='exclusive-replacement') {
          previousBackup=await page.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'));
          expect(previousBackup).not.toBeNull();
          await page.evaluate(()=>{
            const setItem=Storage.prototype.setItem;
            document.documentElement.dataset.failRecoveryWrite='1';
            Storage.prototype.setItem=function(key,value){
              if(key==='interpretes-rd:audio-studio:recovery:v1'&&document.documentElement.dataset.failRecoveryWrite==='1') throw new DOMException('Synthetic quota failure','QuotaExceededError');
              setItem.call(this,key,value);
            };
          });
        }
      }
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      await expect(page.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(3);
      await page.getByRole('button',{name:'Modo enfoque',exact:true}).tap();
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      await expect(profile).toHaveCount(1);
      const selector=page.getByRole('combobox',{name:'Ir a intervención'});
      const first=await selector.locator('option').first().getAttribute('value');
      await selector.selectOption(first!);
      for(const theme of ['light','dark']){
        await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
        const buttons=profile.getByRole('button');
        await expect(buttons).toHaveCount(3);
        for(const button of await buttons.all()){
          const bounds=await button.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.width).toBeGreaterThanOrEqual(44);
          expect(bounds!.height).toBeGreaterThanOrEqual(44);
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width+1);
        }
      }
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).tap();
      await expect(profile.getByRole('button',{name:'Cliente · EN',exact:true})).toHaveAttribute('aria-pressed','true');
      await page.getByRole('button',{name:'Confirmar y avanzar'}).tap();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).tap();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).tap();
      await profile.getByRole('button',{name:'Intérprete original — excluir',exact:true}).tap();
      await expect(page.getByRole('button',{name:'Confirmar y avanzar'})).toBeDisabled();
      await page.getByRole('button',{name:'Excluir y avanzar'}).tap();
      await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');
      await expect(page.getByRole('button',{name:'Papelera editorial (1)'})).toBeVisible();
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).tap();
      if(mode==='exclusive-replacement'){
        const alternate=wav();
        alternate.writeInt16LE(1000,44);
        const replacement={name:'replacement.wav',mimeType:'audio/wav',buffer:alternate};
        const originalUrl=await page.locator('audio[controls]').first().getAttribute('src');
        expect(originalUrl).toBeTruthy();
        const source=page.locator('#studio-audio');
        page.once('dialog',dialog=>dialog.dismiss());
        await source.setInputFiles(replacement);
        await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');
        expect(await page.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'))).toBe(previousBackup);
        page.once('dialog',dialog=>dialog.accept());
        await source.setInputFiles(replacement);
        await expect(page.getByText('No se cambió la grabación: no se pudo actualizar el respaldo exclusivo. Conserva tu proyecto y vuelve a intentarlo.',{exact:true})).toBeVisible();
        await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');
        expect(await page.locator('audio[controls]').first().getAttribute('src')).toBe(originalUrl);
        expect(await page.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'))).toBe(previousBackup);
        expect(await page.evaluate(async()=>{
          const state=await navigator.locks.query();
          return state.held?.some(lock=>lock.name===window.editorRecoveryLockName)??false;
        })).toBe(true);
        await page.evaluate(()=>{delete document.documentElement.dataset.failRecoveryWrite;});
        page.once('dialog',dialog=>dialog.accept());
        await source.setInputFiles(replacement);
        await expect.poll(()=>page.locator('audio[controls]').first().getAttribute('src')).not.toBe(originalUrl);
        await expect.poll(()=>page.evaluate(()=>{
          const raw=localStorage.getItem('interpretes-rd:audio-studio:recovery:v1');
          if(!raw)return null;
          const backup=JSON.parse(raw);
          return {confirmed:backup.confirmed,segments:backup.draft.segments.length,excluded:backup.excluded?.segments.length};
        })).toEqual({confirmed:[0,1],segments:2,excluded:1});
        await expect.poll(()=>page.evaluate(async()=>{
          const state=await navigator.locks.query();
          return state.held?.some(lock=>lock.name===window.editorRecoveryLockName)??false;
        })).toBe(false);
        expect(requests).toHaveLength(0);
        return;
      }
      await expect(page.getByRole('button',{name:'Preparar WAV local para asignación'})).toBeEnabled();
      await page.getByRole('button',{name:'Preparar WAV local para asignación'}).tap();
      const link=page.getByRole('link',{name:'Continuar a asignación'});
      await expect(link).toBeVisible();
      const token=new URL((await link.getAttribute('href'))!,'http://127.0.0.1:4178').searchParams.get('studioTransfer')!;
      expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
      // Cancelling the leave-editor warning must not stage the package or lose edits.
      const cancelledDialog=page.waitForEvent('dialog');
      const cancelTap=link.tap();
      const warning=await cancelledDialog;
      const warningMessage=warning.message();
      await warning.dismiss();
      await cancelTap;
      expect(warning.type()).toBe('confirm');
      expect(warningMessage).toContain('Salir de Audio Studio');
      expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href',new RegExp('studioTransfer='+token+'(?:&|$)'));
      await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');

      // Explicitly accepting the same prepared package still works after cancellation.
      page.once('dialog',dialog=>dialog.accept());
      await link.tap();
      const result=await page.evaluate(t=>window.inspectEditorTransfer(t),token);
      expect(result).toEqual({count:2,languages:['en','es'],sizes:[32044,32044],privateTextInManifest:false});
      if(mode==='expired'||mode==='reload'){
        if(mode==='expired'){
          // Advance the browser's wall clock beyond the actual five-minute TTL.
          // Do not modify the handoff module or clear its state manually.
          const now=await page.evaluate(()=>Date.now());
          await page.clock.setFixedTime(now+5*60*1000+1000);
        }else{
          // A real document reload must discard the in-memory package.
          page.once('dialog',dialog=>dialog.accept());
          await page.reload();
          await page.waitForFunction(()=>typeof window.mountEditorAssignment==='function');
        }
        expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
        await page.evaluate(t=>window.mountEditorAssignment(t),token);
        const recovery=page.getByRole('region',{name:'Recuperación de transferencia de Audio Studio'});
        await expect(recovery).toBeVisible();
        await expect(page.getByRole('button',{name:'Activar vista guiada de asignación'})).toBeVisible();
        await expect(page.locator('#roleplay-assignment-recipient')).toBeVisible();
        await expect(page.locator('#roleplay-assignment-review')).toBeVisible();
        await expect(recovery).toContainText('Transferencia no recuperable en esta pestaña');
        await expect(recovery).toContainText('no sobrevive a una recarga');
        await expect(recovery).toContainText('Consulta las sesiones existentes antes de repetir una asignación');
        const restore=recovery.getByRole('link',{name:'Recuperar proyecto en Audio Studio (nueva pestaña)'});
        await expect(restore).toHaveAttribute('href','/admin/roleplays/studio');
        await expect(restore).toHaveAttribute('target','_blank');
        const sessions=recovery.getByRole('link',{name:'Consultar sesiones existentes (nueva pestaña)'});
        await expect(sessions).toHaveAttribute('href','/admin/roleplays');
        await expect(sessions).toHaveAttribute('target','_blank');
        await expect(page.locator('#manifest-roleplay-upload')).toBeEnabled();
        const emptySummary=page.getByRole('region',{name:'Resumen de asignación'});
        await expect(emptySummary).toContainText('Sin seleccionar');
        await expect(emptySummary).toContainText('0 de 1');
        await expect(page.getByRole('button',{name:'Elegir destinatario',exact:true})).toHaveCount(0);
        await expect(page.getByText('Paquete de Audio Studio verificado.',{exact:false})).toHaveCount(0);
        // A separate saved MP3 package is not proof of the original WAV transfer.
        // Synthetic 0.25-second mono silence generated by FFmpeg/libmp3lame.
        const audio=Buffer.from('/+MYxAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV/+MYxHYAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxLEAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV/+MYxMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV','base64');
        const manifest={name:'manifest.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
          segments:[{order:0,title:'Recuperación sintética',file:'saved.mp3',size_bytes:audio.length,sha256:createHash('sha256').update(audio).digest('hex')}]
        }))};
        const saved={name:'saved.mp3',mimeType:'audio/mpeg',buffer:audio};
        const damaged=Buffer.from(audio);
        damaged[damaged.length-1]^=1;
        const upload=page.locator('#manifest-roleplay-upload');
        await upload.setInputFiles([manifest,{...saved,buffer:damaged}]);
        await expect(page.getByText('SHA-256 no coincide: saved.mp3. No publiques el archivo.',{exact:true})).toBeVisible();
        await expect(emptySummary).toContainText('0 de 1');
        await expect(recovery).toBeVisible();
        await upload.setInputFiles([manifest,saved]);
        await expect(page.getByText('Paquete importado y verificado manualmente.',{exact:false})).toBeVisible();
        await expect(emptySummary).toContainText('1 de 1');
        await expect(recovery).toHaveCount(0);
        const manualWarning=page.getByRole('region',{name:'Seguimiento de recuperación manual'});
        await expect(manualWarning).toContainText('Seguimiento anterior no recuperado');
        // The safety warning survives a later failed import, unlike a success toast.
        await upload.setInputFiles([manifest,{...saved,buffer:damaged}]);
        await expect(page.getByText('SHA-256 no coincide: saved.mp3. No publiques el archivo.',{exact:true})).toBeVisible();
        await expect(emptySummary).toContainText('1 de 1');
        await expect(manualWarning).toBeVisible();
        await page.getByLabel('Buscar intérprete').fill('interprete de prueba');
        await page.getByRole('button',{name:'Seleccionar a Intérprete de prueba'}).tap();
        await expect(emptySummary).toContainText('Intérprete de prueba · Intérprete');
        const confirmation=page.waitForEvent('dialog');
        const attempt=page.getByRole('button',{name:'Crear roleplay',exact:true}).tap();
        const dialog=await confirmation;
        const message=dialog.message();
        await dialog.dismiss();
        await attempt;
        expect(message).toContain('El seguimiento de la transferencia anterior no se recuperó');
        await expect(manualWarning).toBeVisible();
        await expect(emptySummary).toContainText('1 de 1');
        expect(requests).toHaveLength(0);
        await testInfo.attach('editor-recovery.json',{body:JSON.stringify({width,mode,missingTransfer:true,recoveryGuidanceVisible:true,initialReadyScenarios:0,manualReadyScenarios:1,tamperRejected:true,manualWarningPreserved:true,creationCancelled:true,blockedRequests:requests.length},null,2),contentType:'application/json'});
        return;
      }
      // Mount the real receiving form within the same browser document.
      await page.evaluate(({token,keyed})=>window.mountEditorAssignment(token,keyed),{token,keyed:keyedMode});
      const initialNavigation=page.getByRole('navigation',{name:'Etapas de asignación'});
      await expect(initialNavigation.getByText('Transferencia de Audio Studio verificada. Revisa los escenarios antes de crear.')).toBeVisible();
      if(mode==='exclusive'){
        const other=await context.newPage();
        try {
          await other.goto('/recovery.html');
          await other.waitForFunction(()=>Boolean(window.recoverySession));
          expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('busy');
          expect(await page.evaluate(t=>window.advanceEditorProduction(t,'unconfirmed'),token)).toBe('saved');
          const backup=await page.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'));
          expect(backup).toContain('"status":"unconfirmed"');
          await page.evaluate(()=>window.leaveEditorAssignment());
          await expect(page.getByText('Asignación cerrada',{exact:true})).toBeVisible();
          await expect.poll(()=>other.evaluate(async()=>{
            const state=await navigator.locks.query();
            return state.held?.some(lock=>lock.name===window.recoveryLockName)??false;
          })).toBe(false);
          expect(await other.evaluate(()=>window.recoverySession.begin())).toBe('acquired');
          expect(await page.evaluate(t=>window.advanceEditorProduction(t,'created'),token)).toBe('backup-changed');
          expect(await other.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'))).toBe(backup);
          await other.evaluate(()=>window.recoverySession.stop());
          expect(requests).toHaveLength(0);
        } finally { await other.close(); }
        return;
      }
      await expect(initialNavigation.getByRole('button',{name:/1\. Destinatario/})).toHaveAttribute('aria-current','step');
      await expect(page.locator('#roleplay-assignment-recipient')).toBeVisible();
      await expect(page.locator('#roleplay-assignment-package')).toBeHidden();
      await expect(page.locator('#roleplay-assignment-review')).toBeHidden();
      await expect(page.getByRole('button',{name:'Crear roleplay',exact:true})).toHaveCount(0);
      await initialNavigation.getByRole('button',{name:'Vista completa de asignación'}).tap();
      await expect(page.getByText('Paquete de Audio Studio verificado. Selecciona el destinatario y revisa los escenarios antes de crear.')).toBeVisible();
      await expect(initialNavigation.getByRole('button',{name:'Activar vista guiada de asignación'})).toBeVisible();
      const summary=page.getByRole('region',{name:'Resumen de asignación'});
      await expect(summary).toContainText('Sin seleccionar');
      await expect(summary).toContainText('2 de 2');
      const assignmentNav=page.getByRole('navigation',{name:'Etapas de asignación'});
      await expect(assignmentNav.getByRole('button',{name:/1\. Destinatario/})).toContainText('Elegir destinatario');
      await expect(assignmentNav.getByRole('button',{name:/2\. Paquete y escenarios/})).toContainText('2 de 2');
      await assignmentNav.getByRole('button',{name:/2\. Paquete y escenarios/}).tap();
      await expect(page.getByRole('heading',{name:'Paquete y escenarios',exact:true})).toBeFocused();
      await page.getByRole('button',{name:'Ir a revisión final',exact:true}).tap();
      await expect(page.getByRole('heading',{name:'Revisión antes de crear',exact:true})).toBeFocused();
      expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
      await expect(page.getByText('Todavía no se ha creado ninguna sesión.',{exact:false})).toBeVisible();
      await page.getByRole('button',{name:'Elegir destinatario',exact:true}).tap();
      await expect(page.getByRole('heading',{name:'¿A quién se asignará?'})).toBeFocused();
      await page.getByLabel('Buscar intérprete').fill('interprete de prueba');
      await page.getByRole('button',{name:'Seleccionar a Intérprete de prueba'}).tap();
      await expect(summary).toContainText('Intérprete de prueba · Intérprete');
      await expect(summary).toContainText('2 de 2');
      await expect(page.getByRole('button',{name:'Revisar destinatario',exact:true})).toBeVisible();
      await expect(assignmentNav.getByRole('button',{name:/1\. Destinatario/})).toContainText('Selección individual lista');
      await assignmentNav.getByRole('button',{name:/1\. Destinatario/}).tap();
      await expect(page.getByRole('heading',{name:'¿A quién se asignará?'})).toBeFocused();
      await page.getByRole('button',{name:'Ir a paquete y escenarios',exact:true}).tap();
      await expect(page.getByRole('heading',{name:'Paquete y escenarios',exact:true})).toBeFocused();
      await assignmentNav.getByRole('button',{name:/3\. Revisión final/}).tap();
      await expect(page.getByRole('heading',{name:'Revisión antes de crear',exact:true})).toBeFocused();
      const reviewActions=summary.getByRole('group',{name:'Accesos de revisión de asignación'});
      await reviewActions.getByRole('button',{name:'Revisar escenarios',exact:true}).tap();
      await expect(page.getByRole('heading',{name:/^Escenarios \(2\//})).toBeFocused();
      await reviewActions.getByRole('button',{name:'Revisar selección del destinatario',exact:true}).tap();
      await expect(page.getByRole('heading',{name:'¿A quién se asignará?'})).toBeFocused();
      await expect(summary).toContainText('Intérprete de prueba · Intérprete');
      await expect(summary).toContainText('2 de 2');
      await assignmentNav.getByRole('button',{name:'Activar vista guiada de asignación'}).tap();
      const recipientScreen=page.locator('#roleplay-assignment-recipient');
      const packageScreen=page.locator('#roleplay-assignment-package');
      const reviewScreen=page.locator('#roleplay-assignment-review');
      await expect(recipientScreen).toBeVisible();
      await expect(packageScreen).toBeHidden();
      await expect(reviewScreen).toBeHidden();
      await expect(page.getByRole('button',{name:'Crear roleplay',exact:true})).toHaveCount(0);
      await page.getByRole('button',{name:'Quitar selección'}).tap();
      await page.getByRole('button',{name:'Ir a paquete y escenarios',exact:true}).tap();
      await expect(packageScreen).toBeVisible();
      await expect(recipientScreen).toBeHidden();
      await page.getByRole('button',{name:'Ir a revisión final',exact:true}).tap();
      await expect(reviewScreen).toBeVisible();
      await expect(packageScreen).toBeHidden();
      await page.getByRole('button',{name:'Crear roleplay',exact:true}).tap();
      await expect(recipientScreen).toBeVisible();
      await expect(page.locator('#roleplay-participant-select')).toBeFocused();
      await page.getByRole('button',{name:'Seleccionar a Intérprete de prueba'}).tap();
      await page.getByRole('button',{name:'Ir a paquete y escenarios',exact:true}).tap();
      await page.getByRole('button',{name:'Ir a revisión final',exact:true}).tap();
      await expect(summary).toContainText('Intérprete de prueba · Intérprete');
      await expect(summary).toContainText('2 de 2');
      await page.getByRole('button',{name:'Volver a paquete y escenarios',exact:true}).tap();
      await expect(packageScreen).toBeVisible();
      await assignmentNav.getByRole('button',{name:'Vista completa de asignación'}).tap();
      await expect(recipientScreen).toBeVisible();
      await expect(packageScreen).toBeVisible();
      await expect(reviewScreen).toBeVisible();
      expect(requests).toHaveLength(0);
      if(keyedMode){
        // All publication and receipt requests are intercepted locally above.
        const readProtectedReceipt=()=>page.evaluate(()=>{
          const raw=localStorage.getItem(window.editorRecoveryStorageKey);
          if(!raw)return null;
          const saved=JSON.parse(raw);
          return {confirmed:saved.confirmed,segments:saved.draft.segments.length,
            excluded:saved.excluded?.segments.length,production:saved.production??[]};
        });
        const holdsRecoveryLock=()=>page.evaluate(async()=>{
          const state=await navigator.locks.query();
          return state.held?.some(lock=>lock.name===window.editorRecoveryLockName)??false;
        });
        if(protectedKeyed){
          expect(await holdsRecoveryLock()).toBe(true);
          expect(await readProtectedReceipt()).toEqual({confirmed:[0,1],segments:2,excluded:1,production:[]});
        }
        await page.getByRole('button',{name:'Crear roleplay',exact:true}).tap();
        const recovery=page.getByRole('region',{name:'Recuperación de creación'});
        await expect(recovery).toContainText('La creación está pendiente de confirmación');
        await expect(page.getByRole('button',{name:'Crear roleplay',exact:true})).toBeDisabled();
        const reference=await recovery.getByLabel('Referencia del intento').inputValue();
        expect(publicationKeys).toHaveLength(1);
        expect(publicationKeys[0]).toMatch(/^[a-f0-9-]{36}$/);
        expect(reference).toBe('rp1:'+publicationKeys[0]+':2');
        const pendingBackup=protectedKeyed?await readProtectedReceipt():null;
        if(protectedKeyed) {
          expect(pendingBackup).toEqual({confirmed:[0,1],segments:2,excluded:1,production:[{key:expect.stringMatching(/^[a-f0-9]{64}$/),status:'unconfirmed'}]});
          expect(await holdsRecoveryLock()).toBe(true);
        }
        if(candidateMode) {
          const other=await context.newPage();
          try {
            await other.goto('/recovery.html');
            await other.waitForFunction(()=>Boolean(window.candidateSession));
            expect(await other.evaluate(()=>window.candidateSession.begin())).toBe('busy');
            expect(await other.evaluate(()=>window.commitLegacyRecovery('legacy-before','legacy-after'))).toEqual({status:'saved'});
            expect(await readProtectedReceipt()).toEqual(pendingBackup);
            expect(await holdsRecoveryLock()).toBe(true);
          } finally { await other.close(); }
        }
        const check=recovery.getByRole('button',{name:'Consultar resultado sin reenviar audios'});
        if(mode==='keyed-reload'){
          // Keep only the explicitly saved reference outside the document.
          // Reload and mount a fresh form with creation paused but receipts enabled.
          page.once('dialog',dialog=>dialog.accept());
          await page.reload();
          await page.waitForFunction(()=>typeof window.mountEditorAssignment==='function');
          await page.evaluate(()=>window.mountEditorAssignment('',false,true));
          await expect(summary).toContainText('0 de 1');
          await expect(summary).toContainText('Sin seleccionar');
          await expect(recovery).toHaveCount(0);
          expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
          await page.getByText('Recuperar una creación anterior',{exact:true}).tap();
          await expect(page.getByText('La creación con clave está pausada.',{exact:false})).toBeVisible();
          const input=page.getByLabel('Referencia de recuperación',{exact:true});
          await input.fill('rp1:invalid:2');
          await page.getByRole('button',{name:'Recuperar intento anterior'}).tap();
          await expect(page.getByText('Introduce una referencia de recuperación válida.')).toBeVisible();
          expect(receiptKeys).toHaveLength(0);
          await input.fill(reference);
          await page.getByRole('button',{name:'Recuperar intento anterior'}).tap();
          await expect(recovery).toContainText('No tienes acceso a la consulta del recibo.');
          await expect(page.getByRole('button',{name:'Crear roleplay',exact:true})).toBeDisabled();
          await expect(page.getByLabel('Buscar intérprete')).toBeDisabled();
          await expect(summary).toContainText('0 de 1');
          await expect(summary).toContainText('Sin seleccionar');
        }else{
          await check.tap();
          await expect(recovery).toContainText('Esto no demuestra que la creación haya fallado.');
          if(protectedKeyed) {
            expect(await readProtectedReceipt()).toEqual(pendingBackup);
            expect(await holdsRecoveryLock()).toBe(true);
          }
        }
        await expect(recovery.getByLabel('Referencia del intento')).toHaveValue(reference);
        await check.tap();
        await expect(recovery).toContainText('El recibo requiere revisión.');
        await expect(recovery.getByLabel('Referencia del intento')).toHaveValue(reference);
        await expect(recovery.getByRole('link',{name:'Ver roleplay recuperado'})).toHaveCount(0);
        if(protectedKeyed) {
          expect(await readProtectedReceipt()).toEqual(pendingBackup);
          expect(await holdsRecoveryLock()).toBe(true);
        }
        await check.tap();
        await expect(recovery).toContainText('Creación confirmada mediante el recibo.');
        await expect(recovery.getByRole('link',{name:'Ver roleplay recuperado'})).toHaveAttribute('href','/admin/roleplays/synthetic-session-101');
        await expect(page.getByRole('button',{name:'Crear roleplay',exact:true})).toBeDisabled();
        expect(publicationKeys).toHaveLength(1);
        expect(receiptKeys).toEqual([publicationKeys[0],publicationKeys[0],publicationKeys[0]]);
        if(protectedKeyed) {
          expect(await readProtectedReceipt()).toEqual({confirmed:[0,1],segments:2,excluded:1,production:[{key:pendingBackup!.production[0].key,status:'created'}]});
          await expect.poll(holdsRecoveryLock).toBe(false);
          const other=await context.newPage();
          try {
            await other.goto('/recovery.html');
            await other.waitForFunction(()=>Boolean(window.recoverySession));
            expect(await other.evaluate(candidate=> (candidate?window.candidateSession:window.recoverySession).begin(),candidateMode)).toBe('acquired');
            expect(await other.evaluate(candidate=>JSON.parse(localStorage.getItem(candidate?window.migrationCandidateKey:'interpretes-rd:audio-studio:recovery:v1')!).production,candidateMode)).toEqual([{key:pendingBackup!.production[0].key,status:'created'}]);
            if(candidateMode) expect(await other.evaluate(()=>localStorage.getItem('interpretes-rd:audio-studio:recovery:v1'))).toBe('legacy-after');
            await other.evaluate(candidate=>(candidate?window.candidateSession:window.recoverySession).stop(),candidateMode);
          } finally { await other.close(); }
        }
        expect(requests).toHaveLength(0);
        await testInfo.attach('editor-receipt.json',{body:JSON.stringify({publicationAttempts:publicationKeys.length,receiptQueries:receiptKeys.length,sameReference:true,reloaded:mode==='keyed-reload',mismatchedReceiptRejected:true,simulatedRecoveryConfirmed:true,unexpectedRequests:requests.length},null,2),contentType:'application/json'});
        return;
      }
      // The normal journey stops before publication.
      expect(requests).toHaveLength(0);
      await testInfo.attach('editor-transfer.json',{body:JSON.stringify({width,...result,cancelledTransferPreserved:true,assignmentImportVerified:true,recipientSelected:true,blockedRequests:requests.length},null,2),contentType:'application/json'});
    });
  }
});

test.describe('immersive workspace navigation in Chromium', () => {
  for (const width of [390, 768, 1280]) {
    test(`preserves edits, pauses audio and returns focus at ${width}px`, async ({ page }, testInfo) => {
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(() => sessionStorage.setItem('studio-guided-view', 'full'));
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
      const player = page.locator('audio').first();
      await expect.poll(() => player.evaluate(el => (el as HTMLAudioElement).duration)).toBe(10);
      await page.getByRole('button', { name: /Añadir fragmento/i }).click();
      await page.getByLabel('Título').fill('Corte de prueba conservado');
      await page.getByRole('button', { name: 'Modo enfoque', exact: true }).click();
      await page.getByRole('group', { name: /Perfil de intervención / }).getByRole('button', { name: 'Cliente · EN' }).click();
      await page.getByRole('button', { name: 'Confirmar y avanzar' }).click();
      await page.getByRole('button', { name: 'Abrir escritorio de edición' }).focus();
      await page.keyboard.press('Enter');

      const header = page.getByRole('group', { name: 'Etapas del escritorio' });
      await expect(header.getByRole('button', { name: 'Salir del escritorio' })).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath(`workspace-edit-${width}.png`), fullPage: true });
      await page.keyboard.press('Shift+Tab');
      await expect(header.getByRole('button', { name: 'Finalizar y exportar' })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(header.getByRole('button', { name: 'Editar proyecto' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(header.getByRole('button', { name: 'Finalizar y exportar' })).toBeFocused();
      await player.evaluate(async el => { const audio = el as HTMLAudioElement; audio.muted = true; await audio.play(); });
      await expect.poll(() => player.evaluate(el => !(el as HTMLAudioElement).paused)).toBe(true);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Preparar paquete del roleplay' })).toBeVisible();
      await expect.poll(() => player.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);
      await expect(player).toBeAttached();
      await page.screenshot({ path: testInfo.outputPath(`workspace-finish-${width}.png`), fullPage: true });

      await page.getByRole('button', { name: 'Editar proyecto' }).click();
      await expect(page.getByLabel('Título')).toHaveValue('Corte de prueba conservado');
      await page.getByRole('button', { name: 'Salir del escritorio' }).click();
      await expect(page.getByRole('button', { name: 'Abrir escritorio de edición' })).toBeFocused();
      await expect(page.getByLabel('Título')).toHaveValue('Corte de prueba conservado');
      await expect(page.getByRole('status', { name: 'Confirmaciones editoriales' })).toContainText('1/1');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(pageErrors).toEqual([]);
    });
  }
});

test.describe('guided default editor',()=>{
  for(const width of [390,1280]){
    test('opens guided by default and prepares a reviewed package at '+width+'px',async({page,context})=>{
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        return url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')?route.continue():route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.goto('/editor.html');
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      await expect(nav).toBeVisible();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','1');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await expect(page.getByRole('button',{name:'Continuar a transcripción',exact:true})).toBeEnabled();
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','2');
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      await expect(profile).toHaveCount(1);
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Intérprete original — excluir',exact:true}).click();
      await profile.getByRole('button',{name:'Español',exact:true}).click();
      await page.getByRole('button',{name:'Excluir y avanzar'}).click();
      await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).click();
      const finalNav=page.getByRole('navigation',{name:'Etapas de finalización'});
      await expect(finalNav.getByRole('button',{name:/3. Asignación/})).toBeDisabled();
      await finalNav.getByRole('button',{name:'Siguiente: Preparación'}).click();
      const alternatives=page.getByRole('region',{name:'Descarga del plan o paquete',includeHidden:true});
      const toggle=page.getByRole('button',{name:/^(Mostrar|Ocultar) opciones alternativas de exportación$/});
      const prepare=page.getByRole('button',{name:'Preparar WAV local para asignación'});
      await expect(toggle).toHaveAttribute('aria-expanded','false');
      await expect(alternatives).toBeHidden();
      await expect(prepare).toBeEnabled();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded','true');
      await expect(alternatives).toBeVisible();
      await expect(alternatives.getByRole('button',{name:'Descargar plan local de cortes (JSON)'})).toBeVisible();
      await toggle.click();
      await expect(alternatives).toBeHidden();
      await expect(prepare).toBeEnabled();
      await prepare.click();
      await expect(finalNav.getByRole('button',{name:'Siguiente: Asignación'})).toBeEnabled();
      await expect(page.getByRole('link',{name:'Continuar a asignación'})).toHaveCount(0);
      await finalNav.getByRole('button',{name:'Siguiente: Asignación'}).click();
      const handoff=page.getByRole('link',{name:'Continuar a asignación'});
      await expect(handoff).toBeVisible();
      const token=new URL((await handoff.getAttribute('href'))!,'http://127.0.0.1:4178').searchParams.get('studioTransfer')!;
      expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
      // No upload or publication, and the page never overflows horizontally.
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    });
  }
  test('remembers the full-view preference across reload',async({page,context})=>{
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4178'&&!new URL(route.request().url()).pathname.startsWith('/api/')?route.continue():route.abort());
    await page.goto('/editor.html');
    await page.getByRole('button',{name:'Vista completa',exact:true}).click();
    await page.reload();
    await expect(page.getByRole('button',{name:'Iniciar flujo guiado'})).toBeVisible();
    await page.getByRole('button',{name:'Iniciar flujo guiado'}).click();
    await page.reload();
    await expect(page.getByRole('navigation',{name:'Etapas del flujo guiado'})).toBeVisible();
  });
});


test.describe('guided dock inside mobile administrative scroll viewport',()=>{
  test.use({hasTouch:true,isMobile:true});
  for(const width of [320,390]){
    test('keeps the dock above the fixed mobile menu at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.goto('/editor.html?shell=mobile');
      const scroll=page.getByTestId('studio-shell-scroll');
      const menu=page.getByRole('navigation',{name:'Menú móvil sintético'});
      const dock=page.getByRole('navigation',{name:'Navegación inferior del flujo guiado'});
      const header=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await expect(dock.getByRole('button',{name:'Siguiente: Transcripción'})).toBeEnabled();
      // Verify actual hit testing, not just locator visibility. A fixed menu
      // can cover an otherwise visible/sticky control.
      const checkDock=async()=>{
        await expect(dock).toHaveCSS('position','sticky');
        await expect.poll(async()=>{
          const [d,m]=await Promise.all([dock.boundingBox(),menu.boundingBox()]);
          return Boolean(d&&m&&d.y>=64&&d.y+d.height<=m.y+1);
        }).toBe(true);
        const controls=dock.getByRole('button');
        for(const button of await controls.all()){
          const bounds=await button.boundingBox();
          expect(bounds).not.toBeNull();
          expect(bounds!.width).toBeGreaterThanOrEqual(44);
          expect(bounds!.height).toBeGreaterThanOrEqual(44);
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(width+1);
          expect(await button.evaluate(element=>{
            const r=element.getBoundingClientRect();
            const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            return hit!==null&&element.contains(hit);
          })).toBe(true);
        }
      };
      for(const theme of ['light','dark']){
        await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
        await scroll.evaluate(el=>{el.scrollTop=0;});
        await checkDock();
        await scroll.evaluate(el=>{el.scrollTop=Math.min(250,el.scrollHeight-el.clientHeight);});
        await checkDock();
      }
      await dock.getByRole('button',{name:'Siguiente: Transcripción'}).tap();
      await expect(header.getByRole('progressbar')).toHaveAttribute('aria-valuenow','2');
      await expect(header.getByRole('heading',{name:'2. Transcripción',exact:true})).toBeFocused();
      await checkDock();
      await dock.getByRole('button',{name:'Anterior',exact:true}).tap();
      await expect(header.getByRole('progressbar')).toHaveAttribute('aria-valuenow','1');
      await expect(page.getByRole('button',{name:'Continuar a transcripción',exact:true})).toBeEnabled();
      // Very short landscape viewport: sticky falls back to static so it
      // cannot consume the whole editing area. It remains reachable by scroll.
      await page.setViewportSize({width,height:500});
      await expect(dock).toHaveCSS('position','static');
      await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
      await expect.poll(async()=>{
        const [d,m]=await Promise.all([dock.boundingBox(),menu.boundingBox()]);
        return Boolean(d&&m&&d.y+d.height<=m.y+1);
      }).toBe(true);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided stage map responds to available editor width',()=>{
  for(const width of [320,390,1280]){
    test('keeps compact route labels and accessible details at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto('/editor.html');
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      const map=nav.getByRole('list',{name:'Mapa de etapas'});
      const stages=map.getByRole('button');
      await expect(stages).toHaveCount(4);
      await expect(stages.nth(0)).toHaveAccessibleName(/Grabación.*Selecciona audio o video/);
      await expect(stages.nth(1)).toHaveAccessibleName(/Transcripción.*Importa subtítulos o usa cortes manuales.*Opcional/);
      const secondary=stages.nth(1).getByText('Importa subtítulos o usa cortes manuales',{exact:true});
      await expect(secondary).toHaveCSS('position',width<600?'absolute':'static');
      await expect(nav.getByRole('heading',{name:'1. Grabación',exact:true})).toBeVisible();
      await expect(nav.getByText('Selecciona audio o video',{exact:true}).last()).toBeVisible();
      const bounds=await map.boundingBox();
      expect(bounds).not.toBeNull();
      if(width<600)expect(bounds!.height).toBeLessThanOrEqual(140);
      for(const stage of await stages.all()){
        const box=await stage.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);
      }
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await expect(stages.nth(1)).toBeEnabled();
      await stages.nth(1).click();
      const title=nav.getByRole('heading',{name:'2. Transcripción',exact:true});
      await expect(title).toBeFocused();
      await expect(stages.nth(1)).toHaveAttribute('aria-current','step');
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','2');
      await expect(title.locator('..')).toHaveCSS('animation-name','none');
      // A desktop-width viewport with constrained editor content must
      // compact too; this exercises container queries, not just media queries.
      if(width===1280){
        await page.locator('#root').evaluate(el=>{el.style.maxWidth='500px';});
        await expect(secondary).toHaveCSS('position','absolute');
        await page.locator('#root').evaluate(el=>{el.style.maxWidth='';});
        await expect(secondary).toHaveCSS('position','static');
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided contextual review tools',()=>{
  for(const width of [390,1280]){
    test('switches review panels without changing the project at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      await expect(profile).toHaveCount(1);
      const selector=page.getByRole('combobox',{name:'Ir a intervención'});
      const selected=await selector.inputValue();
      const before=await selector.locator('option').allTextContents();
      const review=page.getByRole('button',{name:/^Centro de revisión \(/});
      const timeline=page.getByRole('button',{name:/^(Mostrar|Ocultar) línea de tiempo$/});
      const reviewPanel=page.getByRole('region',{name:'Centro de revisión editorial'});
      const timelinePanel=page.locator('#studio-focused-timeline');
      await review.click();
      await expect(reviewPanel).toBeFocused();
      await expect(review).toHaveAttribute('aria-expanded','true');
      await timeline.click();
      await expect(timelinePanel).toBeFocused();
      await expect(reviewPanel).toHaveCount(0);
      await expect(review).toHaveAttribute('aria-expanded','false');
      await review.click();
      await expect(reviewPanel).toBeFocused();
      await expect(timelinePanel).toHaveCount(0);
      await review.click();
      await expect(reviewPanel).toHaveCount(0);
      await expect(selector).toHaveValue(selected);
      expect(await selector.locator('option').allTextContents()).toEqual(before);
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      // Preserve the original independent timeline and review toggles in full view.
      await page.getByRole('button',{name:'Vista completa',exact:true}).click();
      await review.click();
      await timeline.click();
      await expect(reviewPanel).toBeVisible();
      await expect(timelinePanel).toBeVisible();
      expect(await selector.locator('option').allTextContents()).toEqual(before);
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided editorial trash handoff',()=>{
  for(const width of [390,1280]){
    test('locates and restores excluded cuts without auto-confirmation at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      const selector=page.getByRole('combobox',{name:'Ir a intervención'});
      const confirmations=page.getByRole('status',{name:'Confirmaciones editoriales'});
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Intérprete original — excluir',exact:true}).click();
      await profile.getByRole('button',{name:'Español',exact:true}).click();
      const excludedId=await selector.inputValue();
      const originalOptions=await selector.locator('option').allTextContents();
      await expect(confirmations).toContainText('2/3');
      await page.getByRole('button',{name:'Excluir y avanzar'}).click();
      await expect(confirmations).toContainText('2/2');
      const trash=page.getByRole('button',{name:'Papelera editorial (1)',exact:true});
      const timeline=page.getByRole('button',{name:/^(Mostrar|Ocultar) línea de tiempo$/});
      const review=page.getByRole('button',{name:/^Centro de revisión \(/});
      const trashPanel=page.getByRole('region',{name:'Intervenciones excluidas'});
      const reviewPanel=page.getByRole('region',{name:'Centro de revisión editorial'});
      const timelinePanel=page.locator('#studio-focused-timeline');
      await review.click();
      await trash.click();
      await expect(trashPanel).toBeFocused();
      await expect(reviewPanel).toHaveCount(0);
      await timeline.click();
      await expect(timelinePanel).toBeFocused();
      await expect(trashPanel).toHaveCount(0);
      await page.getByRole('combobox',{name:'Localizar corte en línea de tiempo'}).selectOption('x:'+excludedId);
      await expect(trashPanel).toBeFocused();
      await expect(timelinePanel).toHaveCount(0);
      await expect(confirmations).toContainText('2/2');
      await trashPanel.getByRole('button',{name:/^Recuperar /}).click();
      await expect(trashPanel).toHaveCount(0);
      await expect(selector).toHaveValue(excludedId);
      expect(await selector.locator('option').allTextContents()).toEqual(originalOptions);
      await expect(confirmations).toContainText('2/3');
      await expect(page.getByRole('button',{name:'Confirmar y avanzar'})).toBeDisabled();
      // The restored original interpreter still needs human correction or
      // exclusion. Automatic review must preserve the other confirmations.
      await timeline.click();
      await page.getByRole('button',{name:'Revisar intervenciones del intérprete',exact:true}).click();
      await expect(reviewPanel).toBeFocused();
      await expect(timelinePanel).toHaveCount(0);
      await expect(reviewPanel.getByLabel('Tipo de incidencia')).toHaveValue('interpreter');
      const bulk=page.getByRole('button',{name:'Excluir 1 intervención del intérprete',exact:true});
      page.once('dialog',dialog=>dialog.dismiss());
      await bulk.click();
      await expect(confirmations).toContainText('2/3');
      await expect(reviewPanel).toBeVisible();
      page.once('dialog',dialog=>dialog.accept());
      await bulk.click();
      await expect(trashPanel).toBeFocused();
      await expect(reviewPanel).toHaveCount(0);
      await expect(confirmations).toContainText('2/2');
      await expect(trash).toBeVisible();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided final quality return',()=>{
  for(const width of [390,1280]){
    test('returns from final quality to the focused review desk at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      const stages=nav.getByRole('list',{name:'Mapa de etapas'}).getByRole('button');
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      const selector=page.getByRole('combobox',{name:'Ir a intervención'});
      const confirmations=page.getByRole('status',{name:'Confirmaciones editoriales'});
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await expect(confirmations).toContainText('1/3');
      const options=await selector.locator('option').allTextContents();
      const timeline=page.getByRole('button',{name:/^(Mostrar|Ocultar) línea de tiempo$/});
      const timelinePanel=page.locator('#studio-focused-timeline');
      const reviewPanel=page.getByRole('region',{name:'Centro de revisión editorial'});
      await timeline.click();
      await page.getByRole('button',{name:'Volver a lista',exact:true}).click();
      await stages.nth(3).click();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','4');
      await page.getByRole('button',{name:'Ver todas las pendientes',exact:true}).click();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      await expect(reviewPanel).toBeFocused();
      await expect(timelinePanel).toHaveCount(0);
      await expect(profile).toHaveCount(1);
      await expect(confirmations).toContainText('1/3');
      expect(await selector.locator('option').allTextContents()).toEqual(options);
      await timeline.click();
      await stages.nth(3).click();
      await page.getByRole('button',{name:'Corregir primera incidencia',exact:true}).click();
      await expect(nav.getByRole('progressbar')).toHaveAttribute('aria-valuenow','3');
      await expect(timelinePanel).toHaveCount(0);
      await expect(reviewPanel).toHaveCount(0);
      await expect(profile).toHaveCount(1);
      await expect(confirmations).toContainText('1/3');
      expect(await selector.locator('option').allTextContents()).toEqual(options);
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided finalization resume',()=>{
  for(const width of [390,1280]){
    test('prioritizes pending quality on reentry and preserves the clean preparation step at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      const stages=nav.getByRole('list',{name:'Mapa de etapas'}).getByRole('button');
      const finalNav=page.getByRole('navigation',{name:'Etapas de finalización'});
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      const confirmations=page.getByRole('status',{name:'Confirmaciones editoriales'});
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await expect(confirmations).toContainText('1/3');
      await stages.nth(3).click();
      await finalNav.getByRole('button',{name:'Siguiente: Preparación'}).click();
      await expect(finalNav.getByRole('button',{name:/2. Preparación/})).toHaveAttribute('aria-current','step');
      await stages.nth(2).click();
      await expect(confirmations).toContainText('1/3');
      await stages.nth(3).click();
      await expect(finalNav.getByRole('button',{name:/1. Calidad/})).toHaveAttribute('aria-current','step');
      await expect(page.getByRole('region',{name:'Calidad antes de publicar'})).toBeVisible();
      await stages.nth(2).click();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Intérprete original — excluir',exact:true}).click();
      await profile.getByRole('button',{name:'Español',exact:true}).click();
      await page.getByRole('button',{name:'Excluir y avanzar'}).click();
      await expect(confirmations).toContainText('2/2');
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).click();
      await finalNav.getByRole('button',{name:'Siguiente: Preparación'}).click();
      await stages.nth(2).click();
      await expect(confirmations).toContainText('2/2');
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).click();
      await expect(finalNav.getByRole('button',{name:/2. Preparación/})).toHaveAttribute('aria-current','step');
      await expect(finalNav.getByRole('button',{name:/3. Asignación/})).toBeDisabled();
      expect(blocked).toHaveLength(0);
    });
  }
});


test.describe('guided prepared package validity feedback',()=>{
  for(const width of [390,1280]){
    test('preserves the package across navigation and explains invalidation after editing at '+width+'px',async({page,context})=>{
      const blocked:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/'))return route.continue();
        blocked.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await page.getByRole('button',{name:'Continuar a transcripción',exact:true}).click();
      await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
      const nav=page.getByRole('navigation',{name:'Etapas del flujo guiado'});
      const stages=nav.getByRole('list',{name:'Mapa de etapas'}).getByRole('button');
      const finalNav=page.getByRole('navigation',{name:'Etapas de finalización'});
      const profile=page.getByRole('group',{name:/Perfil de intervención /});
      const selector=page.getByRole('combobox',{name:'Ir a intervención'});
      const confirmations=page.getByRole('status',{name:'Confirmaciones editoriales'});
      const validity=page.getByRole('status',{name:'Vigencia del paquete'});
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await profile.getByRole('button',{name:'Intérprete original — excluir',exact:true}).click();
      await profile.getByRole('button',{name:'Español',exact:true}).click();
      await page.getByRole('button',{name:'Excluir y avanzar'}).click();
      await expect(confirmations).toContainText('2/2');
      const first=await selector.locator('option').first().getAttribute('value');
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).click();
      await finalNav.getByRole('button',{name:'Siguiente: Preparación'}).click();
      await page.getByRole('button',{name:'Preparar WAV local para asignación'}).click();
      await finalNav.getByRole('button',{name:'Siguiente: Asignación'}).click();
      const link=page.getByRole('link',{name:'Continuar a asignación'});
      const oldHref=await link.getAttribute('href');
      expect(oldHref).toContain('studioTransfer=');
      await stages.nth(2).click();
      await selector.selectOption(first!);
      await stages.nth(3).click();
      await expect(link).toHaveAttribute('href',oldHref!);
      await expect(validity).toHaveCount(0);
      await stages.nth(2).click();
      await profile.getByRole('button',{name:'Hispanohablante · ES',exact:true}).click();
      await expect(confirmations).toContainText('1/2');
      await stages.nth(3).click();
      await expect(validity).toBeVisible();
      await expect(validity).toContainText('El paquete anterior ya no está disponible.');
      await expect(finalNav.getByRole('button',{name:/3. Asignación/})).toBeDisabled();
      await expect(link).toHaveCount(0);
      await stages.nth(2).click();
      await selector.selectOption(first!);
      await profile.getByRole('button',{name:'Cliente · EN',exact:true}).click();
      await page.getByRole('button',{name:'Confirmar y avanzar'}).click();
      await expect(confirmations).toContainText('2/2');
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).click();
      await expect(validity).toBeVisible();
      await finalNav.getByRole('button',{name:/2. Preparación/}).click();
      await page.getByRole('button',{name:'Preparar WAV local para asignación'}).click();
      await finalNav.getByRole('button',{name:'Siguiente: Asignación'}).click();
      await expect(validity).toHaveCount(0);
      await expect(link).toBeVisible();
      expect(await link.getAttribute('href')).not.toEqual(oldHref);
      expect(blocked).toHaveLength(0);
    });
  }
});


test('explicit candidate migration reviews the original recording and restores only after consent',async({page,context})=>{
  const legacyKey='interpretes-rd:audio-studio:recovery:v1';
  const candidateKey='interpretes-rd:audio-studio:recovery:isolated-v2';
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')?route.continue():route.abort();
  });
  await context.addInitScript(()=>sessionStorage.setItem('studio-guided-view','full'));
  const legacy=await context.newPage();
  try {
    await legacy.setViewportSize({width:390,height:844});
    await legacy.goto('/editor.html');
    await expect(legacy.getByRole('region',{name:'Gestión experimental de respaldos'})).toHaveCount(0);
    await legacy.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
    await expect.poll(()=>legacy.locator('audio[controls]').first().evaluate(el=>(el as HTMLAudioElement).duration)).toBe(10);
    await legacy.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
    await expect(legacy.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(3);
    await legacy.getByRole('button',{name:'Activar guardado local',exact:true}).click();
    await expect(legacy.getByRole('status',{name:'Estado del respaldo local'})).toContainText('Respaldo local actualizado');
    await legacy.getByRole('button',{name:'Pausar guardado local',exact:true}).click();
    const original=await legacy.evaluate(key=>localStorage.getItem(key),legacyKey);
    expect(original).toBeTruthy();
    expect(JSON.parse(original!).draft.segments).toHaveLength(3);
    await page.setViewportSize({width:390,height:844});
    await page.goto('/editor.html?exclusive=candidate');
    const panel=page.getByRole('region',{name:'Gestión experimental de respaldos'});
    const inspect=panel.getByRole('button',{name:'Revisar respaldo anterior'});
    const summary=panel.getByRole('region',{name:'Resumen de respaldo anterior'});
    const status=panel.getByRole('status',{name:'Estado de migración de respaldo'});
    await expect(inspect).toBeDisabled();
    const wrong=wav();
    wrong.writeInt16LE(12345,44);
    await page.locator('#studio-audio').setInputFiles({name:'different.wav',mimeType:'audio/wav',buffer:wrong});
    await expect(inspect).toBeEnabled();
    await inspect.click();
    await expect(status).toContainText('No se pudo verificar');
    await expect(summary).toHaveCount(0);
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBeNull();
    await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
    await expect(inspect).toBeEnabled();
    await inspect.click();
    await expect(summary).toContainText('3 cortes');
    await expect(summary).not.toContainText('PRIVATE_FIXTURE');
    const copy=summary.getByRole('button',{name:'Copiar al respaldo protegido'});
    page.once('dialog',dialog=>dialog.dismiss());
    await copy.click();
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBeNull();
    page.once('dialog',dialog=>dialog.accept());
    await copy.click();
    await expect(status).toContainText('Copia creada.');
    await expect(page.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(0);
    const candidate=await page.evaluate(key=>localStorage.getItem(key),candidateKey);
    expect(candidate).toBeTruthy();
    expect(JSON.parse(candidate!).draft.segments).toEqual(JSON.parse(original!).draft.segments);
    expect(await page.evaluate(key=>localStorage.getItem(key),legacyKey)).toBe(original);
    const compare=panel.getByRole('button',{name:'Comparar ambos respaldos'});
    const comparison=panel.getByRole('region',{name:'Comparación de respaldos'});
    await compare.click();
    await expect(comparison).toContainText('Contenido editorial y recibos equivalentes');
    // An older build can edit V1 without altering V2. Equal counts must not
    // hide different editorial content, nor should the last comparison linger.
    const changed=await legacy.evaluate(({key,original})=>{
      const parsed=JSON.parse(original!);
      parsed.draft.segments[0].title='Edición sintética divergente';
      const next=JSON.stringify(parsed);
      localStorage.setItem(key,next);
      return next;
    },{key:legacyKey,original});
    await expect(comparison).toHaveCount(0);
    await compare.click();
    await expect(comparison).toContainText('Se detectaron diferencias de proyecto o producción');
    await expect(comparison).toContainText('Edición: diferente');
    await expect(comparison).not.toContainText('Edición sintética divergente');
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBe(candidate);
    expect(await page.evaluate(key=>localStorage.getItem(key),legacyKey)).toBe(changed);
    await legacy.evaluate(({key,original})=>localStorage.setItem(key,original!),{key:legacyKey,original});
    await expect(comparison).toHaveCount(0);
    const archive=page.getByRole('region',{name:'Archivo de recuperación protegido'});
    const archiveStatus=archive.getByRole('status',{name:'Estado del archivo de recuperación'});
    const archiveInput=archive.getByLabel('Archivo de recuperación JSON');
    await expect(page.getByRole('button',{name:'Eliminar respaldo local',exact:true})).toHaveCount(0);
    await archive.getByRole('button',{name:'Revisar respaldo protegido'}).click();
    await expect(archiveStatus).toContainText('Respaldo protegido verificado');
    const downloadPromise=page.waitForEvent('download');
    await archive.getByRole('button',{name:'Descargar archivo de recuperación'}).click();
    const download=await downloadPromise;
    expect(download.suggestedFilename()).toBe('audio-studio-recuperacion-v2.json');
    const archivePath=await download.path();
    expect(archivePath).toBeTruthy();
    await archiveInput.setInputFiles({name:'different.json',mimeType:'application/json',buffer:Buffer.from(changed)});
    await expect(archive).toContainText('La copia no coincide; no se permite eliminar.');
    const remove=archive.getByRole('button',{name:'Eliminar solo respaldo protegido V2'});
    await expect(remove).toBeDisabled();
    await archiveInput.setInputFiles(archivePath!);
    await expect(archive).toContainText('La copia coincide con el respaldo revisado.');
    page.once('dialog',dialog=>dialog.dismiss());
    await remove.click();
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBe(candidate);
    page.once('dialog',dialog=>dialog.accept());
    await remove.click();
    await expect(archiveStatus).toContainText('Respaldo protegido eliminado.');
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBeNull();
    expect(await page.evaluate(key=>localStorage.getItem(key),legacyKey)).toBe(original);
    await archiveInput.setInputFiles(archivePath!);
    const reimport=archive.getByRole('button',{name:'Importar archivo al respaldo protegido'});
    await expect(reimport).toBeEnabled();
    page.once('dialog',dialog=>dialog.accept());
    await reimport.click();
    await expect(archiveStatus).toContainText('Archivo importado.');
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBe(candidate);
    const restore=page.getByRole('button',{name:'Recuperar respaldo local',exact:true});
    await expect(restore).toBeEnabled();
    await restore.click();
    await expect(page.getByRole('status',{name:'Estado del respaldo local',includeHidden:true})).toContainText(/Respaldo recuperado|Respaldo local actualizado/);
    await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('0/3');
    expect(await page.evaluate(key=>localStorage.getItem(key),legacyKey)).toBe(original);
  }finally{await legacy.close();}
});


test('privacy removal without original audio requires fresh consent and preserves V1',async({page,context})=>{
  const legacyKey='interpretes-rd:audio-studio:recovery:v1';
  const candidateKey='interpretes-rd:audio-studio:recovery:isolated-v2';
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')?route.continue():route.abort();
  });
  await page.addInitScript(({legacyKey,candidateKey})=>{
    localStorage.setItem(legacyKey,'legacy-preserved');
    localStorage.setItem(candidateKey,'{damaged');
  },{legacyKey,candidateKey});
  await page.setViewportSize({width:390,height:844});
  await page.goto('/editor.html?exclusive=candidate');
  const panel=page.getByRole('region',{name:'Archivo de recuperación protegido'});
  const status=panel.getByRole('status',{name:'Estado del archivo de recuperación'});
  await expect(panel.getByRole('button',{name:'Revisar respaldo protegido'})).toBeDisabled();
  await panel.getByText('Eliminación excepcional por privacidad',{exact:true}).click();
  const review=panel.getByRole('button',{name:'Revisar eliminación por privacidad'});
  const consent=panel.getByRole('checkbox',{name:'Entiendo que puedo perder definitivamente el respaldo V2 sin una copia recuperable.'});
  const remove=panel.getByRole('button',{name:'Eliminar V2 sin copia verificada'});
  await review.click();
  await expect(remove).toBeDisabled();
  await consent.check();
  page.once('dialog',dialog=>dialog.dismiss());
  await remove.click();
  expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBe('{damaged');
  const other=await context.newPage();
  try{
    await other.goto('/recovery.html');
    await other.evaluate(key=>localStorage.setItem(key,'{new-damaged'),candidateKey);
    await expect(remove).toHaveCount(0);
    await review.click();
    await expect(consent).not.toBeChecked();
    await consent.check();
    await other.waitForFunction(()=>Boolean(window.candidateSession));
    expect(await other.evaluate(()=>window.candidateSession.begin())).toBe('acquired');
    page.once('dialog',dialog=>dialog.accept());
    await remove.click();
    await expect(status).toContainText('Otra pestaña utiliza');
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBe('{new-damaged');
    await other.evaluate(()=>window.candidateSession.stop());
    page.once('dialog',dialog=>dialog.accept());
    await remove.click();
    await expect(status).toContainText('Respaldo protegido eliminado por privacidad.');
    expect(await page.evaluate(key=>localStorage.getItem(key),candidateKey)).toBeNull();
    expect(await page.evaluate(key=>localStorage.getItem(key),legacyKey)).toBe('legacy-preserved');
  }finally{await other.close();}
});


test('version reload is vetoed during exclusive acquisition before and after the pending render',async({page,context})=>{
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')?route.continue():route.abort();
  });
  await page.addInitScript(()=>sessionStorage.setItem('studio-guided-view','full'));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/editor.html?exclusive=candidate');
  await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
  await expect.poll(()=>page.locator('audio[controls]').first().evaluate(el=>(el as HTMLAudioElement).duration)).toBe(10);
  await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
  await expect(page.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(3);
  // Delay the actual browser lock request. The synchronous probe runs
  // inside the request itself, before React can commit the pending state.
  await page.evaluate(()=>{
    const manager=navigator.locks;
    const original=manager.request.bind(manager);
    const reload=()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true}));
    Object.defineProperty(manager,'request',{configurable:true,value:(...args:Parameters<LockManager['request']>)=>{
      if(args[0]!==window.editorRecoveryLockName)return original(...args);
      document.documentElement.dataset.immediateReloadAllowed=String(reload());
      return new Promise<void>(resolve=>{
        document.addEventListener('test:release-recovery-request',()=>resolve(),{once:true});
        document.documentElement.dataset.heldRecoveryRequest='1';
      }).then(()=>original(...args));
    }});
  });
  const start=page.getByRole('button',{name:'Activar guardado local',exact:true});
  await start.click();
  await expect(page.locator('html')).toHaveAttribute('data-held-recovery-request','1');
  await expect(page.locator('html')).toHaveAttribute('data-immediate-reload-allowed','false');
  await expect(start).toBeDisabled();
  expect(await page.evaluate(()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true})))).toBe(false);
  expect(await page.evaluate(()=>localStorage.getItem(window.editorRecoveryStorageKey))).toBeNull();
  await page.evaluate(()=>document.dispatchEvent(new Event('test:release-recovery-request')));
  await expect(page.getByRole('status',{name:'Estado del respaldo local'})).toContainText('Respaldo local actualizado');
  expect(await page.evaluate(()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true})))).toBe(true);
  const saved=await page.evaluate(()=>localStorage.getItem(window.editorRecoveryStorageKey));
  expect(saved).toBeTruthy();
  expect(JSON.parse(saved!).draft.segments).toHaveLength(3);
  await page.getByRole('button',{name:'Pausar guardado local',exact:true}).click();
  await expect.poll(()=>page.evaluate(async()=>{
    const locks=await navigator.locks.query();
    return locks.held?.some(lock=>lock.name===window.editorRecoveryLockName)??false;
  })).toBe(false);
  expect(await page.evaluate(()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true})))).toBe(true);
});


test('version reload preserves the last valid candidate backup when storage is full',async({page,context})=>{
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    return url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')?route.continue():route.abort();
  });
  await page.addInitScript(()=>sessionStorage.setItem('studio-guided-view','full'));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/editor.html?exclusive=candidate');
  await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
  await expect.poll(()=>page.locator('audio[controls]').first().evaluate(el=>(el as HTMLAudioElement).duration)).toBe(10);
  const status=page.getByRole('status',{name:'Estado del respaldo local'});
  await page.getByRole('button',{name:'Activar guardado local',exact:true}).click();
  await expect(status).toContainText('Respaldo local actualizado');
  const previous=await page.evaluate(()=>{
    const key=window.editorRecoveryStorageKey;
    const original=Storage.prototype.setItem;
    document.documentElement.dataset.failRecoveryWrite='1';
    Storage.prototype.setItem=function(storageKey,value){
      if(storageKey===key&&document.documentElement.dataset.failRecoveryWrite==='1'){
        throw new DOMException('Synthetic quota failure','QuotaExceededError');
      }
      original.call(this,storageKey,value);
    };
    return localStorage.getItem(key);
  });
  expect(previous).toBeTruthy();
  await page.locator('#studio-transcript').setInputFiles({name:'synthetic.srt',mimeType:'application/x-subrip',buffer:srt});
  await expect(page.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(3);
  await expect(status).toContainText('Cambios sin respaldar');
  expect(await page.evaluate(()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true})))).toBe(false);
  expect(await page.evaluate(()=>localStorage.getItem(window.editorRecoveryStorageKey))).toBe(previous);
  await expect(page.getByRole('group',{name:/Perfil de intervención /})).toHaveCount(3);
  expect(await page.evaluate(async()=>{
    const locks=await navigator.locks.query();
    return locks.held?.some(lock=>lock.name===window.editorRecoveryLockName)??false;
  })).toBe(true);
  await page.evaluate(()=>{delete document.documentElement.dataset.failRecoveryWrite;});
  expect(await page.evaluate(()=>window.dispatchEvent(new Event('app:before-version-reload',{cancelable:true})))).toBe(true);
  await expect(status).toContainText('Respaldo local actualizado');
  const saved=await page.evaluate(()=>localStorage.getItem(window.editorRecoveryStorageKey));
  expect(saved).toBeTruthy();
  expect(saved).not.toBe(previous);
  expect(JSON.parse(saved!).draft.segments).toHaveLength(3);
});
