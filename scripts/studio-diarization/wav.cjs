'use strict';
// Check the actual WAV container before the native decoder: readWave may
// return only channel 1 of a stereo file. Accept ordinary mono PCM16 only.
function inspectMonoPcm(bytes) {
  const fail=()=>{throw new Error('audio_format');};
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>10_000_000||
     bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||
     bytes.readUInt32LE(4)!==bytes.length-8)fail();
  let format=false,dataBytes=0,foundData=false,offset=12,chunks=0;
  while(offset+8<=bytes.length){
    if(++chunks>128)fail();
    const tag=bytes.toString('ascii',offset,offset+4);
    const size=bytes.readUInt32LE(offset+4),from=offset+8,end=from+size,next=end+(size%2);
    if(end>bytes.length||next>bytes.length)fail();
    if(tag==='fmt '){
      if(format||foundData||size<16||bytes.readUInt16LE(from)!==1||
         bytes.readUInt16LE(from+2)!==1||bytes.readUInt32LE(from+4)!==16000||
         bytes.readUInt32LE(from+8)!==32000||bytes.readUInt16LE(from+12)!==2||
         bytes.readUInt16LE(from+14)!==16)fail();
      format=true;
    }else if(tag==='data'){
      if(!format||foundData||size<2||size%2!==0||size>16000*300*2)fail();
      foundData=true;dataBytes=size;
    }
    offset=next;
  }
  if(!format||!foundData||offset!==bytes.length)fail();
  return dataBytes/2;
}
module.exports={inspectMonoPcm};
