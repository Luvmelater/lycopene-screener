// Offline session storage and export. Keep PNG Blobs as ZIP parts, never
// concatenate a complete archive into a JavaScript buffer or a data URL.
(function(){
  'use strict';
  const table=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);
    return i;
  });
  function crc32(bytes){
    let crc=-1;
    for(let i=0;i<bytes.length;i++)crc=(crc>>>8)^table[(crc^bytes[i])&255];
    return (crc^-1)>>>0;
  }
  async function encode(frame){
    const canvas=document.createElement('canvas');
    canvas.width=frame.width;canvas.height=frame.height;
    try{
      canvas.getContext('2d').putImageData(new ImageData(frame.data,frame.width,frame.height),0,0);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob || !blob.size)throw Error('PNG 编码失败');
      return {blob,crc:crc32(new Uint8Array(await blob.arrayBuffer()))};
    }finally{canvas.width=canvas.height=0;}
  }
  async function decode({blob}){
    const url=URL.createObjectURL(blob),image=new Image(),canvas=document.createElement('canvas');
    try{
      image.src=url;
      await image.decode();
      canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      return ctx.getImageData(0,0,canvas.width,canvas.height);
    }finally{URL.revokeObjectURL(url);canvas.width=canvas.height=0;}
  }

  function zip(entries){
    const files=[],directory=[],encoder=new TextEncoder();
    let offset=0,size=0;
    for(const {name,blob,crc} of entries){
      const key=encoder.encode(name);
      const header=new Uint8Array(30+key.length),central=new Uint8Array(46+key.length);
      const h=new DataView(header.buffer),c=new DataView(central.buffer);
      h.setUint32(0,0x04034b50,true);
      h.setUint16(4,20,true);
      h.setUint16(6,0x800,true);
      h.setUint16(12,33,true); // DOS date 1980-01-01
      h.setUint32(14,crc,true);
      h.setUint32(18,blob.size,true);
      h.setUint32(22,blob.size,true);
      h.setUint16(26,key.length,true);
      header.set(key,30);
      c.setUint32(0,0x02014b50,true);
      c.setUint16(4,20,true);
      central.set(header.subarray(4,30),6);
      c.setUint32(42,offset,true);
      central.set(key,46);
      files.push(header,blob);
      directory.push(central);
      size+=central.length;
      offset+=header.length+blob.size;
      if(offset+size>0xffffffff)throw RangeError('文件过大');
    }
    const end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);
    end.setUint16(8,entries.length,true);
    end.setUint16(10,entries.length,true);
    end.setUint32(12,size,true);
    end.setUint32(16,offset,true);
    return new Blob([...files,...directory,end],{type:'application/zip'});
  }

  const pad=n=>String(n).padStart(2,'0');
  const filename=p=>'round-'+pad(p.round)+'-frame-'+pad(p.sequence)+'.png';
  function summarize(photos){
    return [...new Set(photos.map(p=>p.round))].sort((a,b)=>a-b).map(round=>{
      const group=photos.filter(p=>p.round===round);
      const accepted=group.filter(p=>p.registration.accepted).length;
      return {round,frames:group.length,accepted,skipped:group.length-accepted,
        captureMs:Math.max(...group.map(p=>p.quality?.elapsedMs||0))||null,
        registrationMs:group.reduce((sum,p)=>sum+(p.registration.elapsedMs||0),0),
        matches:group.reduce((sum,p)=>sum+p.registration.count,0),
        analysisMs:group.reduce((sum,p)=>sum+p.analysisMs,0)};
    });
  }

  // No raw user agent, URL, source filename, stream IDs or EXIF.
  function environment(nav,win){
    const ua=nav.userAgent||'';
    const browser=ua.match(/(MicroMessenger|EdgA?|CriOS|FxiOS|Firefox|Chrome|Version)\/(\d+(?:\.\d+)*)/g)||[];
    return {browser,os:ua.match(/Android [\d.]+|(?:iPhone )?OS [\d_]+|Windows NT [\d.]+|Mac OS X [\d_]+|Linux/)?.[0]||'unknown',
      mobile:/Mobile|Android|iPhone|iPad/.test(ua),cores:nav.hardwareConcurrency,memoryGB:nav.deviceMemory,
      viewport:{width:win.innerWidth,height:win.innerHeight,pixelRatio:win.devicePixelRatio}};
  }
  function bundle({photos,colonies,stats,settings,screening,version,elapsedMs,csv,device}){
    const entries=[];
    const frames=photos.map(p=>{
      const {round,sequence,width,height,quality,metrics,registration,analysisMs,dish,count,kind}=p;
      const file=filename(p);
      entries.push({name:file,blob:p.raw.blob,crc:p.raw.crc});
      return {file,round,sequence,kind,width,height,preview:quality,metrics,dish:dish||null,count,
        registration,analysisMs,detectorSettings:p.failed?p.settings:undefined};
    });
    const report={schema:1,app:'LycoScope',assetVersion:version,exportedAt:new Date().toISOString(),
      device,settings,screening,elapsedMs,rounds:summarize(photos),frames,stats,
      // viewScores and viewRanks use analysis order, including unmatched
      // frames. Entirely rejected attempts are separate from this vector.
      viewFiles:photos.filter(p=>!p.failed).map(filename),
      colonies:colonies.map(({sampling,...c})=>({...c,samplePixels:sampling?.pixels.length}))};
    for(const [name,text] of [['diagnostics.json',JSON.stringify(report)],['report.csv',csv]]){
      const bytes=new TextEncoder().encode(text);
      entries.push({name,blob:new Blob([bytes]),crc:crc32(bytes)});
    }
    return zip(entries);
  }

  // Invoked directly in the click handler to retain transient user activation.
  async function share(blob,nav,download){
    try{
      if(nav.share && nav.canShare && typeof File==='function'){
        const files=[new File([blob],'LycoScope-'+Date.now()+'.zip',{type:blob.type})];
        if(nav.canShare({files})){
          await nav.share({files});
          return 'shared';
        }
      }
    }catch(error){
      if(error?.name==='AbortError')return 'cancelled';
    }
    download(blob,'zip');
    return 'download';
  }
  const api={encode,decode,zip,crc32,summarize,environment,bundle,share};
  if(typeof module==='object' && module.exports)module.exports=api;
  else globalThis.ColonySession=api;
})();
