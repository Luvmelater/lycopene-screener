// Pure preview quality and capture state. No camera or timer ownership here.
(function(){
  'use strict';
  function inFrame({width:w,height:h},d){
    if(!d || !(d.minor>=.2*Math.min(w,h)))return false;
    // Horizontal and vertical extents of the fitted, possibly tilted ellipse.
    const det=d.a*d.c-d.b*d.b;
    const rx=det>0?Math.sqrt(d.c/det):d.minor,ry=det>0?Math.sqrt(d.a/det):d.minor;
    return Math.min(d.x,w-d.x)>=rx-1 && Math.min(d.y,h-d.y)>=ry-1;
  }

  function metrics({width:w,height:h,data},d){
    // Use the center for component-mode photos without a fitted rim.
    const whole=inFrame({width:w,height:h},d);
    const span=whole?d.minor:Math.min(w,h)/2;
    const x=Math.round(whole?d.x:w/2),y=Math.round(whole?d.y:h/2);
    const r=Math.floor(.62*span);
    let fine=0,wide=0,light=0,n=0;
    for(let v=Math.max(1,y-r);v<Math.min(h-2,y+r);v+=2)for(let u=Math.max(1,x-r);u<Math.min(w-2,x+r);u+=2){
      const p=4*(v*w+u)+1;
      const a=data[p]-data[p+4],b=data[p]-data[p+4*w];
      const c=data[p-4]-data[p+8],e=data[p-4*w]-data[p+8*w];
      fine+=Math.min(1600,a*a+b*b);
      wide+=Math.min(3600,c*c+e*e);
      light+=data[p];n++;
    }
    return {w,h,x,y,whole,span,light:light/n,sharp:fine/Math.max(1,wide),texture:wide/n};
  }
  function quality(frame,result){
    if(!inFrame(frame,result.dish) || result.count<12)return null;
    return {...metrics(frame,result.dish),points:result.colonies};
  }

  // Compare adjacent previews only. Geometric fusion handles accumulated drift.
  function steady(a,b){
    if(!a || !b || a.w!==b.w || a.h!==b.h || Math.abs(a.light-b.light)>18 ||
       Math.abs(a.span-b.span)>.065*a.span)return false;
    const limit=Math.max(3,.045*a.span)**2;
    if((a.x-b.x)**2+(a.y-b.y)**2>limit)return false;
    const used=new Set();
    for(const p of a.points){
      let best=limit,match;
      for(const q of b.points){
        const dx=p.x-q.x;
        if(dx*dx>best)continue;
        const dist=dx*dx+(p.y-q.y)**2;
        if(dist<best && !used.has(q)){best=dist;match=q;}
      }
      if(match)used.add(match);
    }
    return used.size>=.52*Math.max(a.points.length,b.points.length);
  }

  const defaultFrames=5;
  function create(target=defaultFrames){
    if(![3,5,7].includes(target))throw new RangeError('请选择 3、5 或 7 帧');
    let previous,last,frames,reference,missing,skips,started;
    function reset(){
      previous=null;frames=[];reference=0;last=-Infinity;missing=skips=0;started=null;
    }
    reset();
    const ready=time=>!!previous && time-last<=1800;
    function status(message){
      return {message:message+' '+frames.length+' / '+target,accepted:frames.length};
    }
    function advance(q,time,still){
      if(time-last>1800)reset();
      if(!q){
        // A single failed fit is common during autofocus.
        if(++missing>=2)reset();
        skips++;
        return status('请将整皿对准镜头');
      }
      missing=0;
      if(previous && (previous.w!==q.w || previous.h!==q.h ||
          Math.abs(previous.span-q.span)>.23*previous.span ||
          Math.hypot(previous.x-q.x,previous.y-q.y)>.28*previous.span))reset();
      last=time;
      if(!(q.light>=60 && q.light<=239 && q.texture>=14 && q.sharp>=.18 && q.sharp>=reference*.77)){
        skips++;
        return status('跳过模糊或曝光异常帧');
      }
      const stable=steady(previous,q);
      previous=q;
      if(started===null)started=time;
      // Limit the influence of an isolated sharpness spike on subsequent frames.
      reference=reference?reference*.7+Math.min(q.sharp,reference*1.25)*.3:q.sharp;
      if(!stable || !still){
        if(frames.length)skips++;
        return status(frames.length?'稍稳一下，已保留':'整皿入镜，准备采集');
      }
      const {points,...quality}=q;
      frames.push({frame:still,quality:{...quality,count:points.length,skips,timeMs:time,elapsedMs:time-started},sequence:frames.length+1});
      if(frames.length<target)return status('正在采集清晰画面');
      const index=frames.reduce((best,f,i)=>f.quality.sharp>frames[best].quality.sharp?i:best,0);
      const [primary]=frames.splice(index,1);
      const batch=[primary,...frames].map(p=>({...p,name:'连拍第 '+p.sequence+' 帧'}));
      reset();
      return {message:'正在匹配 '+target+' 帧红度…',batch};
    }
    return {advance,reset,ready};
  }
  const api={quality,metrics,inFrame,steady,create,defaultFrames};
  if(typeof module==='object' && module.exports)module.exports=api;
  else globalThis.ColonyCapture=api;
})();
