// Pure preview quality and capture state. No camera or timer ownership here.
(function(){
  'use strict';
  function quality({width:w,height:h,data},result){
    const d=result.dish;
    if(!d || result.count<12 || d.minor<.2*Math.min(w,h) ||
      d.x<.94*d.minor || d.y<.94*d.minor || w-d.x<.94*d.minor || h-d.y<.94*d.minor)return null;
    // Measure texture inside the dish, so sharp ruler marks cannot win.
    // Compare single-pixel gradients with three-pixel gradients for defocus.
    let fine=0,wide=0,light=0,n=0;
    const r=Math.floor(.62*d.minor),x=Math.round(d.x),y=Math.round(d.y);
    for(let v=y-r;v<y+r;v+=2)for(let u=x-r;u<x+r;u+=2){
      const p=4*(v*w+u)+1;
      const a=data[p]-data[p+4],b=data[p]-data[p+4*w];
      const c=data[p-4]-data[p+8],e=data[p-4*w]-data[p+8*w];
      fine+=Math.min(1600,a*a+b*b);
      wide+=Math.min(3600,c*c+e*e);
      light+=data[p];n++;
    }
    return {w,h,light:light/n,sharp:fine/Math.max(1,wide),texture:wide/n,
      points:result.colonies,span:d.minor};
  }

  // Check actual locations, not just a stationary rim or a similar count.
  function steady(a,b){
    if(!a || a.w!==b.w || a.h!==b.h || Math.abs(a.light-b.light)>10 ||
       Math.abs(a.span-b.span)>.035*a.span)return false;
    const limit=Math.max(2,.016*a.span)**2;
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
    return used.size>=.63*Math.max(a.points.length,b.points.length);
  }

  const defaultFrames=5;
  function create(target=defaultFrames){
    if(![3,5,7].includes(target))throw new RangeError('请选择 3、5 或 7 帧');
    let anchor,start,last,frames,best,count;
    function reset(){
      anchor=null;frames=[];count=0;best=0;last=-Infinity;
    }
    reset();
    function advance(q,time,still){
      if(!q || q.light<60 || q.light>239 || q.texture<14 || q.sharp<.18){
        reset();
        return {message:q?'等待对焦和曝光稳定':'请将整皿对准镜头'};
      }
      if(time-last>1500 || !steady(anchor,q)){
        reset();anchor=q;start=time;
      }
      last=time;
      best=Math.max(best,q.sharp);
      if(q.sharp<best*.77){reset();return {message:'画面模糊，请保持稳定'};}
      count++;
      if(count<5 || time-start<650 || !still)return {message:'保持稳定，准备自动定格'};
      frames.push({frame:still,quality:q.sharp,sequence:frames.length+1});
      if(frames.length<target)return {message:'正在采集清晰画面 '+frames.length+' / '+target};
      // Keep capture numbers stable when promoting the sharpest frame.
      const index=frames.reduce((best,f,i)=>f.quality>frames[best].quality?i:best,0);
      const [primary]=frames.splice(index,1);
      const batch=[primary,...frames].map(({frame,sequence})=>({frame,sequence,name:'连拍第 '+sequence+' 帧'}));
      reset();
      return {message:'正在匹配 '+target+' 帧红度…',batch};
    }
    return {advance,reset,ready:time=>count>=4 && time-start>=650 && time-last<=1500};
  }
  const api={quality,steady,create,defaultFrames};
  if(typeof module==='object' && module.exports)module.exports=api;
  else globalThis.ColonyCapture=api;
})();
