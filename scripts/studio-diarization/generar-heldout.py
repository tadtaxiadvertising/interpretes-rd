#!/usr/bin/env python3
"""Held-out synthetic speech only; no real identities or external audio."""
import pathlib, subprocess, tempfile, wave
import numpy as np

SR=16000
OUT=pathlib.Path(__file__).resolve().parent
DIALOGUES={
 'billing':[
 ('client','en','I received a duplicate invoice.'),
 ('interpreter','es','Recibí una factura duplicada.'),
 ('spanish','es','¿Cuál es el número de cuenta?'),
 ('interpreter','en','What is the account number?'),
 ('client','en','It ends in seven.'),
 ('interpreter','es','Termina en siete.'),
 ('spanish','es','Ya encontré el pago.'),
 ('interpreter','en','I found the payment.'),
 ('client','en','Can you send the correction today?'),
 ('interpreter','es','¿Puede enviar la corrección hoy?'),
 ('spanish','es','Sí, claro.'),
 ('interpreter','en','Yes, of course.')],
 'delivery':[
 ('client','en','Is the package ready for collection?'),
 ('interpreter','es','¿Está listo el paquete para recogerlo?'),
 ('spanish','es','Todavía no.'),
 ('interpreter','en','Not yet.'),
 ('client','en','When should I return?'),
 ('interpreter','es','¿Cuándo debo regresar?'),
 ('spanish','es','Después de las cinco, por favor.'),
 ('interpreter','en','After five, please.'),
 ('client','en','Great, thank you.'),
 ('interpreter','es','Muy bien, gracias.'),
 ('spanish','es','Hasta luego.'),
 ('interpreter','en','See you later.')]
}
VOICES={
 'billing':{'client':('m2',55,156),'spanish':('f4',62,168),'interpreter':('m5',40,147)},
 'delivery':{'client':('f1',54,176),'spanish':('f3',49,163),'interpreter':('f5',59,155)}
}
def synthesize(dialogue, rng):
    clips=[]
    with tempfile.TemporaryDirectory() as temp:
        for i,(role,lang,phrase) in enumerate(DIALOGUES[dialogue]):
            variant,pitch,speed=VOICES[dialogue][role]
            path=pathlib.Path(temp)/f'{i}.wav'
            subprocess.run(['espeak','-v',('en-us' if lang=='en' else 'es')+'+'+variant,
                '-p',str(pitch),'-s',str(speed),'-w',str(path),phrase],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            pcm=subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-ar',str(SR),'-ac','1','-f','s16le','-'])
            a=np.frombuffer(pcm,dtype='<i2').astype(np.float32)/32768
            nz=np.flatnonzero(np.abs(a)>.008)
            if not len(nz): raise ValueError('empty synthetic turn')
            a=a[max(0,nz[0]-160):min(len(a),nz[-1]+161)]
            clips.append(a*float(rng.uniform(.22,.44))/max(float(np.max(np.abs(a))),.001))
    return clips

def fixture(dialogue,mode,clips,rng):
    pos=int(.3*SR); rows=[]
    for i,(clip,(role,_,_)) in enumerate(zip(clips,DIALOGUES[dialogue])):
        start=pos;end=start+len(clip);rows.append((start,end,role))
        gap={'clean':(.36,.52,.44,.30),'rapid':(.03,.00,.08,.12),'phone':(.18,.35,.16,.26)}[mode][i%4]
        pos=end+round(gap*SR)
        if mode=='phone' and i in (1,5,9):pos=end-min(round(.42*SR),len(clip)//4,len(clips[i+1])//4)
    audio=np.zeros(max(e for _,e,_ in rows)+round(.3*SR),np.float32)
    for clip,(s,e,_) in zip(clips,rows):audio[s:e]+=clip
    if mode=='phone':
        # Zero-phase approximate telephone band limitation, not a real codec.
        spectrum=np.fft.rfft(audio);hz=np.fft.rfftfreq(len(audio),1/SR)
        spectrum[(hz<300)|(hz>3400)]=0
        audio=np.fft.irfft(spectrum,n=len(audio)).astype(np.float32)
        audio+=rng.normal(0,.004,len(audio)).astype(np.float32)
    if not np.isfinite(audio).all() or np.max(np.abs(audio))>=1 or len(audio)>60*SR:raise ValueError('fixture bounds')
    name=f'heldout-{dialogue}-{mode}'
    with wave.open(str(OUT/(name+'.wav')),'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(SR);w.writeframes((audio*32767).astype('<i2').tobytes())
    (OUT/(name+'.rttm')).write_text(''.join(f'SPEAKER studio 1 {s/SR:.3f} {(e-s)/SR:.3f} <NA> <NA> {role} <NA> <NA>\n' for s,e,role in rows))
    print(name,round(len(audio)/SR,3),'seconds',len(rows),'turns')
if __name__=='__main__':
    rng=np.random.default_rng(1484)
    for dialogue in DIALOGUES:
        clips=synthesize(dialogue,rng)
        for mode in ('clean','rapid','phone'):fixture(dialogue,mode,clips,rng)
