import numpy as np, subprocess, tempfile, wave, json, pathlib, hashlib
out=pathlib.Path(__file__).resolve().parent; sr=16000
# Independent synthetic conversation: distinct voice variants, speed and content.
turns=[('cliente','en','Welcome to the service desk. What can I do for you?'),('interprete','es','Bienvenido al centro de atención. ¿En qué puedo ayudarle?'),('hispanohablante','es','Quisiera consultar el estado de mi solicitud.'),('interprete','en','I would like to check the status of my request.'),('cliente','en','Could you confirm the reference number?'),('interprete','es','¿Podría confirmar el número de referencia?'),('hispanohablante','es','Sí, tengo la información en mi correo.'),('interprete','en','Yes, I have the information in my email.'),('cliente','en','Thank you. I will check the information now.'),('interprete','es','Gracias. Voy a revisar la información ahora.'),('hispanohablante','es','Perfecto, espero su respuesta.'),('interprete','en','Perfect, I will wait for your answer.')]
voice={'cliente':('f2',48,142),'hispanohablante':('m4',45,160),'interprete':('m1',58,150)}
rng=np.random.default_rng(20261203)
clips=[]
with tempfile.TemporaryDirectory() as td:
 for i,(role,lang,text) in enumerate(turns):
  variant,pitch,speed=voice[role]; wav=pathlib.Path(td)/f'{i}.wav'
  subprocess.run(['espeak','-v',('en-us' if lang=='en' else 'es')+'+'+variant,'-p',str(pitch),'-s',str(speed),'-w',str(wav),text],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  pcm=subprocess.check_output(['ffmpeg','-v','error','-i',str(wav),'-ar',str(sr),'-ac','1','-f','s16le','-'])
  a=np.frombuffer(pcm,dtype='<i2').astype(np.float32)/32768
  nz=np.flatnonzero(np.abs(a)>0.008); a=a[max(0,nz[0]-160):min(len(a),nz[-1]+161)]
  a=a*float(rng.uniform(0.28,0.65))/max(np.max(np.abs(a)),0.001); clips.append(a)
def stamp(t):
 ms=round(t*1000); return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'
for mode in ['consecutiva','solapamientos']:
 pos=int(.3*sr); specs=[]
 for i,a in enumerate(clips):
  start=pos; end=start+len(a); specs.append((start,end,*turns[i])); pos=end+int((.28,.46,.19,.38)[i%4]*sr)
  if mode=='solapamientos' and i in (1,5,9): pos=end-int(.35*sr)
 total=max(s[1] for s in specs)+int(.3*sr); audio=np.zeros(total,np.float32)
 for a,(s,e,*_) in zip(clips,specs): audio[s:e]+=a
 audio=np.clip(audio+rng.normal(0,0.0015,total).astype(np.float32),-.98,.98)
 mode='alternativa-'+mode
 wav=out/(mode+'.wav')
 with wave.open(str(wav),'wb') as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((audio*32767).astype('<i2').tobytes())
 subprocess.run(['ffmpeg','-v','error','-y','-i',str(wav),'-codec:a','libmp3lame','-b:a','64k',str(out/(mode+'.mp3'))],check=True)
 (out/(mode+'.rttm')).write_text(''.join(f'SPEAKER studio 1 {s/sr:.3f} {(e-s)/sr:.3f} <NA> <NA> {r} <NA> <NA>\n' for s,e,r,l,t in specs))
 (out/(mode+'.srt')).write_text('\n\n'.join(f'{i+1}\n{stamp(s/sr)} --> {stamp(e/sr)}\n{t}' for i,(s,e,r,l,t) in enumerate(specs))+'\n')
 (out/(mode+'.json')).write_text(json.dumps({'duration':total/sr,'turns':[dict(start=s/sr,end=e/sr,role=r,language=l,text=t) for s,e,r,l,t in specs]},ensure_ascii=False,indent=2))
 print(mode,round(total/sr,3),'seconds',len(specs),'turns')
