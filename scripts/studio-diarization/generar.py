import numpy as np, subprocess, tempfile, wave, json, pathlib, hashlib
out=pathlib.Path(__file__).resolve().parent; sr=16000
turns=[('cliente','en','Good morning. How may I help you today?'),('interprete','es','Buenos días. ¿En qué puedo ayudarle hoy?'),('hispanohablante','es','Necesito cambiar la fecha de mi cita.'),('interprete','en','I need to change the date of my appointment.'),('cliente','en','Would next Tuesday at ten work for you?'),('interprete','es','¿Le conviene el próximo martes a las diez?'),('hispanohablante','es','Sí, pero necesito confirmar el lugar.'),('interprete','en','Yes, but I need to confirm the location.'),('cliente','en','The appointment is at the main office.'),('interprete','es','La cita es en la oficina principal.'),('hispanohablante','es','Muchas gracias por su ayuda.'),('interprete','en','Thank you very much for your help.')]
voice={'cliente':('m3',35,155),'hispanohablante':('m2',60,146),'interprete':('f3',52,165)}
clips=[]
with tempfile.TemporaryDirectory() as td:
 for i,(role,lang,text) in enumerate(turns):
  variant,pitch,speed=voice[role]; wav=pathlib.Path(td)/f'{i}.wav'
  subprocess.run(['espeak','-v',('en-us' if lang=='en' else 'es')+'+'+variant,'-p',str(pitch),'-s',str(speed),'-w',str(wav),text],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  pcm=subprocess.check_output(['ffmpeg','-v','error','-i',str(wav),'-ar',str(sr),'-ac','1','-f','s16le','-'])
  a=np.frombuffer(pcm,dtype='<i2').astype(np.float32)/32768
  nz=np.flatnonzero(np.abs(a)>0.008); a=a[max(0,nz[0]-160):min(len(a),nz[-1]+161)]
  a=a*0.65/max(np.max(np.abs(a)),0.001); clips.append(a)
def stamp(t):
 ms=round(t*1000); return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'
for mode in ['consecutiva','solapamientos']:
 pos=int(.3*sr); specs=[]
 for i,a in enumerate(clips):
  start=pos; end=start+len(a); specs.append((start,end,*turns[i])); pos=end+int(.32*sr)
  if mode=='solapamientos' and i in (2,6,10): pos=end-int(.25*sr)
 total=max(s[1] for s in specs)+int(.3*sr); audio=np.zeros(total,np.float32)
 for a,(s,e,*_) in zip(clips,specs): audio[s:e]+=a
 audio=np.clip(audio,-.98,.98)
 wav=out/(mode+'.wav')
 with wave.open(str(wav),'wb') as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((audio*32767).astype('<i2').tobytes())
 subprocess.run(['ffmpeg','-v','error','-y','-i',str(wav),'-codec:a','libmp3lame','-b:a','64k',str(out/(mode+'.mp3'))],check=True)
 (out/(mode+'.rttm')).write_text(''.join(f'SPEAKER studio 1 {s/sr:.3f} {(e-s)/sr:.3f} <NA> <NA> {r} <NA> <NA>\n' for s,e,r,l,t in specs))
 (out/(mode+'.srt')).write_text('\n\n'.join(f'{i+1}\n{stamp(s/sr)} --> {stamp(e/sr)}\n{t}' for i,(s,e,r,l,t) in enumerate(specs))+'\n')
 (out/(mode+'.json')).write_text(json.dumps({'duration':total/sr,'turns':[dict(start=s/sr,end=e/sr,role=r,language=l,text=t) for s,e,r,l,t in specs]},ensure_ascii=False,indent=2))
 print(mode,round(total/sr,3),'seconds',len(specs),'turns')
