import { expect, test } from '@playwright/test';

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
  for(const width of [320,390]){
    test(`classifies and transfers reviewed cuts at ${width}px`,async({page,context},testInfo)=>{
      const requests:string[]=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='http://127.0.0.1:4178'&&!url.pathname.startsWith('/api/')) return route.continue();
        requests.push(url.pathname);return route.abort();
      });
      await page.setViewportSize({width,height:844});
      await page.goto('/editor.html');
      await page.locator('#studio-audio').setInputFiles({name:'synthetic.wav',mimeType:'audio/wav',buffer:wav()});
      await expect(page.locator('#studio-transcript')).toBeVisible();
      await expect.poll(()=>page.locator('audio[controls]').first().evaluate(el=>(el as HTMLAudioElement).duration)).toBe(10);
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
      await profile.getByRole('button',{name:'Intérprete original — excluir · EN',exact:true}).tap();
      await expect(page.getByRole('button',{name:'Confirmar y avanzar'})).toBeDisabled();
      await page.getByRole('button',{name:'Excluir y avanzar'}).tap();
      await expect(page.getByRole('status',{name:'Confirmaciones editoriales'})).toContainText('2/2');
      await expect(page.getByRole('button',{name:'Papelera editorial (1)'})).toBeVisible();
      await page.getByRole('button',{name:'Revisión completa · Ir a finalizar'}).tap();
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
      // Mount the real receiving form within the same browser document.
      await page.evaluate(t=>window.mountEditorAssignment(t),token);
      await expect(page.getByText('Paquete de Audio Studio verificado. Selecciona el destinatario y revisa los escenarios antes de crear.')).toBeVisible();
      const summary=page.getByRole('region',{name:'Resumen de asignación'});
      await expect(summary).toContainText('Sin seleccionar');
      await expect(summary).toContainText('2 de 2');
      expect(await page.evaluate(t=>window.inspectEditorTransfer(t),token)).toBeNull();
      await expect(page.getByText('Todavía no se ha creado ninguna sesión.',{exact:false})).toBeVisible();
      await page.getByRole('button',{name:'Elegir destinatario',exact:true}).tap();
      await expect(page.getByRole('heading',{name:'¿A quién se asignará?'})).toBeFocused();
      await page.getByLabel('Buscar intérprete').fill('interprete de prueba');
      await page.getByRole('button',{name:'Seleccionar a Intérprete de prueba'}).tap();
      await expect(summary).toContainText('Intérprete de prueba · Intérprete');
      await expect(summary).toContainText('2 de 2');
      await expect(page.getByRole('button',{name:'Revisar destinatario',exact:true})).toBeVisible();
      // Never press Crear roleplay: this is a pre-publication journey.
      expect(requests).toHaveLength(0);
      await testInfo.attach('editor-transfer.json',{body:JSON.stringify({width,...result,cancelledTransferPreserved:true,assignmentImportVerified:true,recipientSelected:true,blockedRequests:requests.length},null,2),contentType:'application/json'});
    });
  }
});
