// EP tube measurements. Geometry is estimated before sampling the unthresholded core.
(function(){
  'use strict';
  const node=typeof module==='object' && module.exports;
  const fusion=node?require('./fusion'):globalThis.ColonyFusion;
  const session=node?require('./session'):globalThis.ColonySession;
  const channels=[0,1,2],blackMax=60,markerMax=78;
  const median=values=>{
    const sorted=values.slice().sort((a,b)=>a-b),n=sorted.length;
    return (sorted[(n-1)>>1]+sorted[n>>1])/2;
  };
  const rgbMedian=colors=>channels.map(i=>median(colors.map(c=>c[i])));
  const excess=([r,g])=>100*(r-g)/Math.max(1,r);
  const rank=rows=>rows.sort((a,b)=>b.score-a.score).map((item,i)=>({...item,rank:i+1}));
  const label=n=>'EP-'+String(n).padStart(3,'0');
  const distance=(p,x,y)=>Math.hypot(p.x-x,p.y-y);

  // Positions are fractions of the full frame, so the same fixed patches can
  // be resampled independently even if the working resolution changes.
  function samplePatch({data,width,height},point){
    const radius=Math.max(2,Math.round(Math.min(width,height)*.012));
    const x=Math.round(point.x*(width-1)),y=Math.round(point.y*(height-1)),colors=[];
    if(!(x>=radius && y>=radius && x+radius<width && y+radius<height))throw Error('参考色采样框超出图像边界');
    for(let j=Math.max(0,y-radius);j<=Math.min(height-1,y+radius);j++)
      for(let i=Math.max(0,x-radius);i<=Math.min(width-1,x+radius);i++){
        const k=(j*width+i)*4;
        colors.push([data[k],data[k+1],data[k+2]]);
      }
    return {x,y,radius,rgb:rgbMedian(colors)};
  }
  function calibrate(frame,points={}){
    const patches={},fmt=c=>c.map(v=>Math.round(v)).join(',');
    for(const key of ['white','black','red']){
      if(points[key])patches[key]=samplePatch(frame,points[key]);
    }
    const black=patches.black?.rgb||[0,0,0],white=patches.white?.rgb;
    if(!patchFits(black,'black'))throw Error('黑色参考过亮或偏灰（当前 RGB '+fmt(black)+'），请点深黑色哑光纸或黑胶带');
    if(white && channels.some(i=>white[i]-black[i]<65)){
      const gap=Math.min(...channels.map(i=>Math.round(white[i]-black[i])));
      throw Error('白色参考偏暗或与黑基准太近（当前 RGB '+fmt(white)+'，三通道差最小仅 '+gap+'，需 ≥ 65），请点纯白无字区');
    }
    const gain=channels.map(i=>white?255/(white[i]-black[i]):1);
    const calibration={patches,black,gain,scale:1};
    if(patches.red){
      const red=correct(patches.red.rgb,calibration),value=excess(red);
      if(value<12 || red[0]-red[2]<10)throw Error('红色参考偏淡或偏蓝（当前 RGB '+fmt(patches.red.rgb)+'，红度 '+value.toFixed(1)+'、红蓝差 '+Math.round(red[0]-red[2])+'，需红度 ≥ 12 且 R-B ≥ 10），请改点纯正红胶带/红卡');
      calibration.scale=100/value;
    }
    return calibration;
  }
  const colorDist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  function patchFits(rgb,key){
    const chroma=Math.max(...rgb)-Math.min(...rgb);
    if(key==='black'){
      if(Math.max(...rgb)<=blackMax)return chroma<=35;
      // Lifted black ink can have a warmer red channel. Neutral mid-grey
      // must not be subtracted as the black level of all three channels.
      const [r,g,b]=rgb;
      return r<=markerMax && r-g>=4 && r>=b && chroma<=16 && .2126*r+.7152*g+.0722*b<=68;
    }
    if(key==='white')return Math.min(...rgb)>=165 && chroma<=35;
    return excess(rgb)>=15 && rgb[0]-rgb[2]>=12;
  }
  // Estimate median color together with inner/border dispersion so patch
  // tracking stays centered on uniform tape instead of stopping on an edge.
  function probePatch({data,width:w,height:h},cx,cy,r,key){
    if(cx<r || cy<r || cx+r>=w || cy+r>=h)return null;
    const step=Math.max(1,Math.round(r/4)),rs=[],gs=[],bs=[];
    for(let y=Math.max(0,cy-r);y<=Math.min(h-1,cy+r);y+=step)
      for(let x=Math.max(0,cx-r);x<=Math.min(w-1,cx+r);x+=step){
        const k=(y*w+x)*4;
        rs.push(data[k]);gs.push(data[k+1]);bs.push(data[k+2]);
      }
    const rgb=[median(rs),median(gs),median(bs)];
    if(!patchFits(rgb,key))return null;
    const inner=rs.map((_,i)=>colorDist([rs[i],gs[i],bs[i]],rgb)).sort((a,b)=>a-b);
    const innerSpread=inner[Math.floor(.8*(inner.length-1))];
    const pad=r+Math.max(2,Math.round(r*.25)),diag=Math.round(pad*.72);
    const ring=[[pad,0],[-pad,0],[0,pad],[0,-pad],[diag,diag],[diag,-diag],[-diag,diag],[-diag,-diag]];
    const outer=ring.map(([dx,dy])=>{
      const x=Math.max(0,Math.min(w-1,cx+dx)),y=Math.max(0,Math.min(h-1,cy+dy)),k=(y*w+x)*4;
      return colorDist([data[k],data[k+1],data[k+2]],rgb);
    }).sort((a,b)=>a-b);
    return {rgb,innerSpread,outerSpread:outer[Math.floor(.75*(outer.length-1))]};
  }
  function sameMaterial(rgb,src,key,ctx){
    const delta=rgb.map((v,i)=>v-src[i]);
    if(key==='white')return Math.max(...delta)-Math.min(...delta)<=22 && Math.max(...delta.map(Math.abs))<=62;
    if(key==='black')return Math.max(...delta)-Math.min(...delta)<=24 && Math.max(...delta.map(Math.abs))<=58;
    if(colorDist(rgb,src)<=34 && Math.abs(excess(rgb)-excess(src))<=6 &&
      Math.abs(rgb[2]/rgb[0]-src[2]/src[0])<=.07)return true;
    if(ctx?.srcCal && ctx?.dstCal && (ctx.dstCal.patches?.white || ctx.dstCal.patches?.black)){
      const s=correct(src,ctx.srcCal),d=correct(rgb,ctx.dstCal);
      if(s[0]>20 && d[0]>20 && Math.abs(excess(d)-excess(s))<=7 && Math.abs(d[2]/d[0]-s[2]/s[0])<=.08)return true;
    }
    return false;
  }
  function matchPatch(frame,approx,key,srcRgb,ctx,guide){
    const {width:w,height:h}=frame,r=Math.max(2,Math.round(Math.min(w,h)*.012));
    const cx=Math.round(approx.x*(w-1)),cy=Math.round(approx.y*(h-1));
    const reach=Math.round(Math.max(w,h)*.14),step=Math.max(2,Math.round(r*.6));
    let bestX=cx,bestY=cy,bestScore=Infinity;
    function consider(x,y){
      const p=probePatch(frame,x,y,r,key);
      const guidedInk=key==='black' && guide;
      if(!p || p.innerSpread>(guidedInk?20:16) || p.outerSpread>(guidedInk?26:24) || !sameMaterial(p.rgb,srcRgb,key,ctx))return;
      const edge=Math.min(x,y,w-1-x,h-1-y);
      const drift=guide?Math.hypot(x-guide.x,y-guide.y):0;
      if(guide && drift>guide.limit)return;
      const score=(key==='black'?6*Math.max(0,5-edge/r):0)+.22*drift+colorDist(p.rgb,srcRgb)+2.5*p.innerSpread+.5*p.outerSpread+.15*Math.hypot(x-cx,y-cy);
      if(score<bestScore){
        const {rgb}=samplePatch(frame,{x:x/(w-1),y:y/(h-1)});
        if(!patchFits(rgb,key) || !sameMaterial(rgb,srcRgb,key,ctx))return;
        bestScore=score;bestX=x;bestY=y;
      }
    }
    consider(cx,cy);
    for(let y=Math.max(r,cy-reach);y<=Math.min(h-1-r,cy+reach);y+=step)
      for(let x=Math.max(r,cx-reach);x<=Math.min(w-1-r,cx+reach);x+=step)consider(x,y);
    if(!Number.isFinite(bestScore) && guide){
      const fine=Math.max(1,Math.floor(step/3));
      for(let y=Math.max(r,cy-reach);y<=Math.min(h-1-r,cy+reach);y+=fine)
        for(let x=Math.max(r,cx-reach);x<=Math.min(w-1-r,cx+reach);x+=fine)
          if(Math.hypot(x-cx,y-cy)<=guide.limit)consider(x,y);
    }
    if(!Number.isFinite(bestScore))return null;
    const fine=Math.max(1,Math.floor(step/3)),bx=bestX,by=bestY;
    for(let y=Math.max(r,by-step);y<=Math.min(h-1-r,by+step);y+=fine)
      for(let x=Math.max(r,bx-step);x<=Math.min(w-1-r,bx+step);x+=fine)consider(x,y);
    const point={x:bestX/(w-1),y:bestY/(h-1),srcRgb};
    const {rgb}=samplePatch(frame,point);
    return patchFits(rgb,key) && sameMaterial(rgb,srcRgb,key,ctx)?point:null;
  }
  // Scan non-pellet regions for the white, black and red reference cards
  // with minimal inner/border color spread.
  function autoPatches(frame,pellets=[]){
    const {data,width:w,height:h}=frame,r=Math.max(2,Math.round(Math.min(w,h)*.012));
    const step=Math.max(3,Math.round(r*.6)),pad=Math.max(4,r+2);
    const nearPellet=(x,y)=>pellets.some(p=>distance(p,x,y)<=Math.max((p.a||r)*2.2,r*2.5));
    function findBest(key,prefilter,strictFit,costFn,maxIn=16,maxOut=24,onCard=false){
      let bx=-1,by=-1,best=Infinity,bProbe=null;
      function consider(x,y){
        if(!onCard && nearPellet(x,y))return;
        const p=probePatch(frame,x,y,r,key);
        if(!p || !strictFit(p.rgb))return;
        const edge=Math.min(x,y,w-1-x,h-1-y);
        if((key==='white' && edge<2*r) || p.innerSpread>maxIn || p.outerSpread>maxOut)return;
        const sc=costFn(p,x,y)+(key==='red' ? .5:3)*Math.max(0,5-edge/r);
        if(sc<best){
          if(key==='black' && !patchFits(samplePatch(frame,{x:x/(w-1),y:y/(h-1)}).rgb,key))return;
          best=sc;bx=x;by=y;bProbe=p;
        }
      }
      for(let y=pad;y<=h-1-pad;y+=step)
        for(let x=pad;x<=w-1-pad;x+=step){
          const k=(y*w+x)*4;
          if(prefilter(data[k],data[k+1],data[k+2]))consider(x,y);
        }
      if(bx<0)return null;
      const fx=bx,fy=by,fine=Math.max(1,Math.floor(step/3));
      for(let y=Math.max(pad,fy-step);y<=Math.min(h-1-pad,fy+step);y+=fine)
        for(let x=Math.max(pad,fx-step);x<=Math.min(w-1-pad,fx+step);x+=fine)consider(x,y);
      return {x:bx/(w-1),y:by/(h-1),rgb:bProbe.rgb,spread:bProbe.innerSpread};
    }
    const chroma=c=>Math.max(...c)-Math.min(...c);
    const whiteCost=p=>p.innerSpread+.6*p.outerSpread+(Math.min(...p.rgb)>=253?4:0)-.06*Math.min(248,Math.min(...p.rgb));
    let white=findBest('white',
      (R,G,B)=>Math.min(R,G,B)>=185 && Math.max(R,G,B)-Math.min(R,G,B)<=28,
      c=>Math.min(...c)>=200 && chroma(c)<=22,
      whiteCost);
    if(!white){
      const lumas=[];
      for(let k=0;k<data.length;k+=4*97)lumas.push((data[k]+data[k+1]+data[k+2])/3);
      const minWhite=Math.max(170,(lumas.length?median(lumas):80)+65);
      white=findBest('white',
        (R,G,B)=>Math.min(R,G,B)>=minWhite-10 && Math.max(R,G,B)-Math.min(R,G,B)<=22,
        c=>Math.min(...c)>=minWhite && chroma(c)<=18,
        whiteCost,12,18);
    }
    let black=findBest('black',
      (R,G,B)=>Math.max(R,G,B)<=markerMax && Math.max(R,G,B)-Math.min(R,G,B)<=28,
      c=>Math.max(...c)<=markerMax && chroma(c)<=25,
      p=>p.innerSpread+.6*p.outerSpread+.15*Math.max(...p.rgb));
    const blkG=black?black.rgb[1]:0;
    const red=findBest('red',
      (R,G,B)=>R>=110 && 100*(R-G)/R>=25 && R-B>=22,
      c=>c[0]>=120 && excess(c)>=30 && c[0]-c[2]>=30,
      p=>p.innerSpread+.6*p.outerSpread+Math.max(0,78-excess(p.rgb))*2+(p.rgb[0]>=252?8:0)+(p.rgb[1]-blkG<15?16:0)-.06*Math.min(40,Math.max(0,p.rgb[1]-blkG)));
    if(white && red){
      const span=Math.hypot((white.x-red.x)*w,(white.y-red.y)*h);
      const limit=Math.max(9*r,Math.min(.18*Math.min(w,h),1.65*span),span*.55);
      const nearby=findBest('black',
        (R,G,B)=>Math.max(R,G,B)<=markerMax && Math.max(R,G,B)-Math.min(R,G,B)<=28,
        c=>Math.max(...c)<=markerMax && chroma(c)<=25,
        (p,x,y)=>{
          const d=Math.min(...[white,red].map(q=>Math.hypot(x-q.x*(w-1),y-q.y*(h-1))));
          const across=Math.abs((x-white.x*(w-1))*(red.y-white.y)*h-(y-white.y*(h-1))*(red.x-white.x)*w)/Math.max(1,span);
          if(d>limit+2*r)return Infinity;
          // A black swatch often has a lighter surround on several sides.
          // Penalize continuous shadows without requiring a particular backing.
          let light=0;
          for(let i=0;i<12;i++){
            const u=x+Math.round(4.5*r*Math.cos(i*Math.PI/6)),v=y+Math.round(4.5*r*Math.sin(i*Math.PI/6));
            if(u>=0 && u<w && v>=0 && v<h && data[4*(v*w+u)+1]>p.rgb[1]+80)light++;
          }
          return 10*Math.max(0,7-light)+.08*Math.max(0,across-10*r)+.01*d+p.innerSpread+.6*p.outerSpread+.36*Math.max(...p.rgb)+.12*Math.max(0,d-limit);
        },20,26,true);
      black=nearby;
    }
    const out={};
    if(white)out.white=white;
    if(black)out.black=black;
    if(red)out.red=red;
    return out;
  }
  function cloudStats(list){
    const mean=f=>list.reduce((s,p)=>s+f(p),0)/list.length;
    const cx=mean(p=>p.x),cy=mean(p=>p.y);
    return {cx,cy,scale:Math.sqrt(2*mean(p=>(p.x-cx)**2+(p.y-cy)**2))};
  }
  function syncPatches(srcFrame,srcView,srcPoints,dstFrame,dstView){
    const mapped={},predicted={};
    if(!srcPoints || !Object.keys(srcPoints).length)return mapped;
    let reg=null;
    if(srcView?.pellets?.length>=6 && dstView?.pellets?.length>=6){
      reg=fusion.register({colonies:srcView.pellets},{colonies:dstView.pellets});
      if(!reg.accepted)reg=null;
    }
    const sc=reg?cloudStats(srcView.pellets):null,dc=reg?cloudStats(dstView.pellets):null;
    for(const key of ['white','black','red']){
      const p=srcPoints[key];
      if(!p)continue;
      let approx=p;
      if(reg && sc.scale>0 && dc.scale>0){
        const u=(p.x*(srcFrame.width-1)-sc.cx)/sc.scale,v=(p.y*(srcFrame.height-1)-sc.cy)/sc.scale,m=reg.matrix;
        const a11=m[0]-u*m[6],a12=m[1]-u*m[7],b1=u-m[2],a21=m[3]-v*m[6],a22=m[4]-v*m[7],b2=v-m[5];
        const det=a11*a22-a12*a21;
        if(Math.abs(det)>1e-8){
          const x=(b1*a22-b2*a12)/det*dc.scale+dc.cx,y=(a11*b2-a21*b1)/det*dc.scale+dc.cy;
          approx={x:Math.max(0,Math.min(1,x/(dstFrame.width-1))),y:Math.max(0,Math.min(1,y/(dstFrame.height-1)))};
        }
      }
      predicted[key]=approx;
      const srcRgb=p.srcRgb||srcView?.calibration?.patches?.[key]?.rgb||samplePatch(srcFrame,p).rgb;
      let ctx=null;
      if(key==='red' && (mapped.white || mapped.black)){
        try{
          const dstCal=calibrate(dstFrame,{...(mapped.white?{white:mapped.white}:{}),...(mapped.black?{black:mapped.black}:{})});
          const srcCal=srcView?.calibration?.patches && (srcView.calibration.patches.white||srcView.calibration.patches.black)?
            srcView.calibration:calibrate(srcFrame,{...(srcPoints.white?{white:srcPoints.white}:{}),...(srcPoints.black?{black:srcPoints.black}:{})});
          ctx={srcCal,dstCal};
        }catch{}
      }
      const match=matchPatch(dstFrame,approx,key,srcRgb,ctx);
      if(match)mapped[key]=match;
    }
    // Use the red card as a translation anchor. White paper can span a large area.
    if(mapped.red){
      const w=dstFrame.width-1,h=dstFrame.height-1;
      for(const key of ['white','black']){
        const p=srcPoints[key];
        if(!p)continue;
        const dx=(predicted[key].x-predicted.red.x)*w,dy=(predicted[key].y-predicted.red.y)*h;
        const guide={x:mapped.red.x*w+dx,y:mapped.red.y*h+dy,
          limit:Math.max((key==='white' ? .18 : .095)*Math.min(w,h),.55*Math.hypot(dx,dy))};
        const rgb=p.srcRgb||srcView?.calibration?.patches?.[key]?.rgb||samplePatch(srcFrame,p).rgb;
        const hit=matchPatch(dstFrame,{x:guide.x/w,y:guide.y/h},key,rgb,null,guide);
        if(hit)mapped[key]=hit;
        else if(key==='black')delete mapped.black;
      }
    }
    return mapped;
  }
  function correct(rgb,{black,gain}){
    return channels.map(i=>Math.max(0,rgb[i]-black[i])*gain[i]);
  }

  function ellipse(indices,width){
    let x=0,y=0,xx=0,xy=0,yy=0;
    const n=indices.length;
    for(const i of indices){
      const a=i%width,b=Math.floor(i/width);
      x+=a;y+=b;xx+=a*a;xy+=a*b;yy+=b*b;
    }
    x/=n;y/=n;xx=xx/n-x*x;xy=xy/n-x*y;yy=yy/n-y*y;
    const delta=Math.hypot(xx-yy,2*xy);
    const a=Math.sqrt(2*(xx+yy+delta)),b=Math.sqrt(Math.max(0,2*(xx+yy-delta)));
    return {x,y,a,b,angle:Math.atan2(2*xy,xx-yy)/2};
  }

  function measure({data,width,height},shape,calibration){
    const {x,y,a,b,angle}=shape,cs=Math.cos(angle),sn=Math.sin(angle);
    const pixels=[];
    // Rescan the interior, including holes. Neither component membership
    // nor a minimum redness is required to contribute to the score.
    for(let j=Math.max(0,Math.ceil(y-a));j<=Math.min(height-1,y+a);j++)
      for(let i=Math.max(0,Math.ceil(x-a));i<=Math.min(width-1,x+a);i++){
        const u=(i-x)*cs+(j-y)*sn,v=(j-y)*cs-(i-x)*sn;
        if((u/a)**2+(v/b)**2>.72**2)continue;
        const k=4*(j*width+i);
        pixels.push([data[k],data[k+1],data[k+2]]);
      }
    if(pixels.length<5)return null;
    // Glare rejection affects the score only, never the detected shape.
    const colors=pixels.map(c=>correct(c,calibration));
    const base=median(colors.map(c=>c[1]+c[2]))/2;
    let clean=pixels.filter((_,i)=>{
      const [r,g,b]=colors[i];
      return Math.min(r,g,b)<235 && (g+b)/2<base+Math.max(18,.14*base)
        && !(g>190 && Math.max(r,g,b)-Math.min(r,g,b)<14);
    });
    const unreliable=clean.length<Math.max(4,pixels.length*.25);
    if(unreliable)clean=pixels;
    const rgb=rgbMedian(clean),normalized=correct(rgb,calibration);
    const glare=1-clean.length/pixels.length,warnings=[];
    if(unreliable)warnings.push('校准后有效像素不足，需复核');
    if(glare>.1)warnings.push('反光较多');
    if(clean.filter(c=>Math.max(...c)>=250).length>=clean.length*.1)warnings.push('高光过曝');
    if(Math.max(...rgb)<75)warnings.push('曝光不足');
    // Bound the influence of mixed edge pixels at one median absolute
    // deviation. This robust mean is local to a tip, never across angles.
    const values=clean.map(c=>excess(correct(c,calibration))),middle=median(values);
    const mad=median(values.map(v=>Math.abs(v-middle)));
    const shift=values.reduce((s,v)=>s+Math.max(-mad,Math.min(mad,v-middle)),0);
    const score=(middle+shift/values.length)*calibration.scale;
    return {...shape,rgb,normalized,score,glare,warnings,pixels:clean.length};
  }

  function detect(frame,points={},single=false,expectedCount=0){
    const {data,width:w,height:h}=frame,side=Math.min(w,h);
    const calibration=calibrate(frame,points),{patches}=calibration;
    const reach=single ? .24*side:Math.max(w,h);
    const left=Math.max(0,Math.floor(w/2-reach)),right=Math.min(w,Math.ceil(w/2+reach));
    const top=Math.max(0,Math.floor(h/2-reach)),bottom=Math.min(h,Math.ceil(h/2+reach));
    // Compensate strong green casts using only a sparse whole-frame sample.
    const cast=[];
    for(let k=0;k<data.length;k+=4*97)cast.push(data[k+1]-data[k]);
    const greenBias=median(cast);
    const offset=greenBias>18?Math.min(32,greenBias+3):0;
    // A dim frame with unequal channel ceilings needs a separate
    // stretch for segmentation. No calibration points enter this estimate.
    const lo=[255,255,255],hi=[0,0,0];
    for(let k=0;k<data.length;k+=4*17)for(let c=0;c<3;c++){
      lo[c]=Math.min(lo[c],data[k+c]);hi[c]=Math.max(hi[c],data[k+c]);
    }
    const stretch=Math.max(...hi)<230 && Math.max(...lo)<40 &&
      Math.min(...hi)>150 && Math.max(...hi)-Math.min(...hi)>12;
    const factors=channels.map(i=>255/(hi[i]-lo[i]||1));
    const detection={lo,factors,stretch,offset,minArea:Math.max(14,Math.round(side*side*.000035))};
    const mask=new Uint8Array(w*h),queue=new Int32Array((right-left)*(bottom-top));
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const i=y*w+x,k=i*4;
      if(redPixel(data,k,detection))mask[i]=1;
    }
    const hits=[],{minArea}=detection;
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const i=y*w+x;
      if(!mask[i])continue;
      let n=1;
      queue[0]=i;mask[i]=0;
      function add(j){if(mask[j]){queue[n++]=j;mask[j]=0;}}
      for(let j=0;j<n;j++){
        const k=queue[j];
        if(k%w)add(k-1);
        if(k%w<w-1)add(k+1);
        add(k-w);add(k+w);
      }
      if(n<minArea || n>side*side*(single ? .22:.04))continue;
      const e=ellipse(queue.subarray(0,n),w);
      if(!validShape(e,n))continue;
      if(single && distance(e,w/2,h/2)>.12*side)continue;
      if(overlapsPatch(e,patches))continue;
      const hit=measure(frame,e,calibration);
      if(hit)hits.push(hit);
    }
    if(single)hits.sort((p,q)=>distance(p,w/2,h/2)-distance(q,w/2,h/2));
    else if(hits.length>=6){
      // Reject small colored flecks and oversized labels relative to the rack.
      const typical=median(hits.map(e=>Math.sqrt(e.a*e.b)));
      for(let i=hits.length-1;i>=0;i--){
        const ratio=Math.sqrt(hits[i].a*hits[i].b)/typical;
        if(ratio<.56 || ratio>1.9)hits.splice(i,1);
      }
      const pitch=pitchOf(hits);
      if(pitch>0){
        for(let i=hits.length-1;i>=0;i--){
          const p=hits[i],nn=Math.min(...hits.filter(q=>q!==p).map(q=>distance(p,q.x,q.y)));
          const clipped=p.x-p.a<=3 || p.y-p.a<=3 || p.x+p.a>=w-4 || p.y+p.a>=h-4;
          if(clipped && nn>pitch*1.9 && hits.length>6)hits.splice(i,1);
        }
      }
    }
    const pellets=single?hits.slice(0,1):hits;
    pellets.forEach((p,i)=>p.id=label(i+1));
    const view={width:w,height:h,calibration,pellets:rank(pellets)};
    if(single)return view;
    return withExpected({...view,detection},expectedCount,frame);
  }
  function redPixel(data,k,{stretch,lo,factors,offset}){
    let r=data[k],g=data[k+1],b=data[k+2];
    if(stretch){
      r=(r-lo[0])*factors[0];g=(g-lo[1])*factors[1];b=(b-lo[2])*factors[2];
    }
    return r>38 && (stretch?r-g>=13 && r-b>=11:r-g+offset>=14 && r-b>=12);
  }
  const validShape=(e,n)=>e.b>=1.5 && e.a<=e.b*2.6 && n>=.41*Math.PI*e.a*e.b;
  const overlapsPatch=(e,patches)=>Object.values(patches).some(p=>distance(p,e.x,e.y)<=e.a+p.radius);
  // Base observations are independent of the preset. Request pixels lazily
  // only when a confirmed internal gap actually needs a local measurement.
  function withExpected(view,expectedCount,frame){
    const {width:w,height:h,calibration,detection}=view;
    const source=view.allPellets||view.pellets;
    const hits=source.some(p=>p.gridRecovered)?rank(source.filter(p=>!p.gridRecovered)):source;
    const fit=expectedCount?fitRack(hits,expectedCount):null;
    const recovered=[];
    if(fit && fit.cells.some((p,k)=>!p && k%fit.cols && k%fit.cols<fit.cols-1)){
      if(!frame)return null;
      const {data}=frame,{minArea}=detection;
      const size=median(hits.map(p=>Math.sqrt(p.a*p.b)));
      fit.cells.forEach((p,k)=>{
        if(p)return;
        const l=fit.lines[Math.floor(k/fit.cols)],c=k%fit.cols;
        const left=l.cells[c-1],right=l.cells[c+1];
        if(!left || !right)return;
        const cx=(left.x+right.x)/2,cy=(left.y+right.y)/2,r=Math.min(l.dx*.38,size*2.5),indices=[];
        for(let y=Math.max(0,Math.floor(cy-r));y<=Math.min(h-1,cy+r);y++)for(let x=Math.max(0,Math.floor(cx-r));x<=Math.min(w-1,cx+r);x++){
          const i=y*w+x,j=4*i;
          if(Math.hypot(x-cx,y-cy)<r && redPixel(data,j,detection))indices.push(i);
        }
        if(indices.length<minArea || indices.length>Math.min(w,h)**2*.04)return;
        const e=ellipse(indices,w);
        const ratio=Math.sqrt(e.a*e.b)/size;
        if(overlapsPatch(e,calibration.patches) || !validShape(e,indices.length) ||
          ratio<.56 || ratio>1.9 || e.a>size*2.3 || distance(e,cx,cy)>l.dx*.35)return;
        const hit=measure(frame,e,calibration);
        if(hit)recovered.push({...hit,id:label(hits.length+recovered.length+1),gridRecovered:true});
      });
    }
    const pellets=recovered.length?rank(hits.concat(recovered)):hits;
    return {...view,pellets,...(view.allPellets?{allPellets:pellets}:{}),recoveryTarget:expectedCount};
  }

  function summarize(values){
    const scores=values.filter(Number.isFinite);
    const score=median(scores),mad=median(scores.map(v=>Math.abs(v-score)));
    const outlierFrames=values.flatMap((v,i)=>scores.length>=3 && Number.isFinite(v) &&
      Math.abs(v-score)>=Math.max(12,4*mad)?[i+1]:[]);
    return {score,outlierFrames,spread:Math.max(...scores)-Math.min(...scores),views:scores.length,viewScores:values};
  }
  function pitchOf(list){
    if(list.length<2)return 0;
    return median(list.map(p=>Math.min(...list.filter(q=>q!==p).map(q=>distance(p,q.x,q.y)))));
  }
  function mapForward(p,srcStats,m,dstStats){
    if(!srcStats.scale || !dstStats.scale)return {x:p.x,y:p.y};
    const u=(p.x-srcStats.cx)/srcStats.scale,v=(p.y-srcStats.cy)/srcStats.scale,w=m[6]*u+m[7]*v+1;
    if(!Number.isFinite(w) || Math.abs(w)<1e-6)return {x:p.x,y:p.y};
    return {x:((m[0]*u+m[1]*v+m[2])/w)*dstStats.scale+dstStats.cx,y:((m[3]*u+m[4]*v+m[5])/w)*dstStats.scale+dstStats.cy};
  }
  // Fit rows independently: perspective changes both pitch and slope across a rack.
  // Evaluate factor pairs of the preset, never a fixed rack size or a colour cutoff.
  const rackCache=new WeakMap(),ambiguousRack=Symbol('ambiguous rack');
  // An unused neighbour one pitch beyond an endpoint creates two possible
  // numberings. A complete extra column is also evidence of a short preset.
  function hasExtension(rack,points,used){
    const extra=points.filter(p=>!used.has(p));
    if(!extra.length)return false;
    for(const {cells,dx} of rack){
      for(const edge of [0,cells.length-1]){
        const a=cells[edge],b=cells[edge?edge-1:1];
        if(a && b && extra.some(p=>distance(p,2*a.x-b.x,2*a.y-b.y)<dx*.32))return true;
      }
    }
    return false;
  }
  function fitRack(points,target){
    let cache=rackCache.get(points);
    if(cache?.has(target))return cache.get(target)===ambiguousRack?null:cache.get(target);
    if(!cache){cache=new Map();rackCache.set(points,cache);}
    const fit=fitRackUncached(points,target);
    cache.set(target,fit);
    return fit===ambiguousRack?null:fit;
  }
  function fitRackUncached(points,target){
    if(target<6 || points.length<target*.85 || points.length>target*2)return null;
    const pitch=pitchOf(points);
    if(!pitch)return null;
    const indices=new Map(points.map((p,i)=>[p,i]));
    // Spatial buckets replace the all-points nearest search in every cell.
    // Endpoint hypotheses are quadratic; local lookup has bounded rack density.
    const buckets=new Map(),bucketSize=pitch*.6;
    const minBX=Math.floor(Math.min(...points.map(p=>p.x))/bucketSize),maxBX=Math.floor(Math.max(...points.map(p=>p.x))/bucketSize),stride=maxBX-minBX+1;
    const minBY=Math.floor(Math.min(...points.map(p=>p.y))/bucketSize),maxBY=Math.floor(Math.max(...points.map(p=>p.y))/bucketSize);
    const bucketKey=(x,y)=>x-minBX+(y-minBY)*stride;
    for(const p of points){const key=bucketKey(Math.floor(p.x/bucketSize),Math.floor(p.y/bucketSize));if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(p);}
    const near=(x0,y0,x1,y1)=>{
      const out=[];
      for(let y=Math.max(minBY,Math.floor(y0/bucketSize));y<=Math.min(maxBY,Math.floor(y1/bucketSize));y++)for(let x=Math.max(minBX,Math.floor(x0/bucketSize));x<=Math.min(maxBX,Math.floor(x1/bucketSize));x++)
        for(const p of buckets.get(bucketKey(x,y))||[])if(p.x>=x0 && p.x<=x1 && p.y>=y0 && p.y<=y1)out.push(p);
      return out;
    };
    const ys=points.map(p=>p.y).sort((a,b)=>a-b);
    const maxRows=Math.ceil((ys[Math.floor(ys.length*.94)]-ys[Math.floor(ys.length*.06)])/pitch)+3;
    let best=null,ambiguous=false;
    for(let cols=2;cols<=target;cols++){
      if(target%cols)continue;
      const height=target/cols,unique=new Map();
      if(height>maxRows)continue;
      for(const a of points)for(const b of points){
        const dx=(b.x-a.x)/(cols-1),dy=(b.y-a.y)/(cols-1);
        if(dx<pitch*.65 || dx>pitch*1.8 || Math.abs(dy)>dx*.6)continue;
        // A bowed row in an oblique photograph is not a straight horizontal
        // cluster. Seed its quadratic ordinate from middle detections. Scan
        // each narrow strip once, rather than scanning every point per cell.
        const span=b.x-a.x,curves=new Map([[0,0]]);
        for(const p of near(a.x+.35*span,(a.y+b.y)/2-pitch*1.4,a.x+.65*span,(a.y+b.y)/2+pitch*1.4)){
          const t=(p.x-a.x)/span;
          if(t<.35 || t>.65)continue;
          const bow=(p.y-a.y-t*(b.y-a.y))/(4*t*(1-t));
          if(Math.abs(bow)<pitch*.8)curves.set(Math.round(bow/(pitch*.09)),bow);
        }
        for(const bow of curves.values()){
          const strip=near(a.x-.025*span,Math.min(a.y,b.y)-Math.abs(bow)-dx*.34,b.x+.025*span,Math.max(a.y,b.y)+Math.abs(bow)+dx*.34).filter(p=>{
            const t=(p.x-a.x)/span;
            return Math.abs(p.y-a.y-t*(b.y-a.y)-bow*4*t*(1-t))<dx*.34;
          });
          if(strip.length<cols-1)continue;
          for(const bend of [-.24,-.12,0,.12,.24]){
          const cells=[],errors=[];let misses=0;
          for(let c=0;c<cols;c++){
            const t=c+bend*c*(cols-1-c)/(cols-1);
            const u=t/(cols-1),x=a.x+t*dx,y=a.y+t*dy+bow*4*u*(1-u);
            let hit=null,err=.42;
            for(const p of strip){
              if(Math.abs(p.x-x)>=err*dx || Math.abs(p.y-y)>=err*dx)continue;
              const d=Math.hypot(p.x-x,p.y-y)/dx;
              if(d<err && !cells.includes(p)){err=d;hit=p;}
            }
            cells.push(hit);errors.push(err);
            if(!hit && ++misses>1)break;
          }
          if(cells.length!==cols)continue;
          const cost=errors.reduce((s,e)=>s+e*e,0)/cols;
          const key=cells.map(p=>p?indices.get(p):-1).join(',');
          if(cost<.04 && cells.filter(Boolean).length>=cols-1 && (!unique.has(key)||cost<unique.get(key).cost)){
            unique.set(key,{cells,cost,y:(a.y+b.y)/2+bow,dx,dy,bend,bow,origin:a});
          }
          }
        }
      }
      const used=new Set(),rack=[];
      for(const line of [...unique.values()].sort((a,b)=>a.cells.filter(p=>!p).length-b.cells.filter(p=>!p).length || a.cost-b.cost)){
        if(line.cells.some(p=>used.has(p)))continue;
        if(rack.some(l=>Math.abs(l.y-line.y)<pitch*.5))continue;
        rack.push(line);
        line.cells.forEach(p=>{if(p)used.add(p);});
        if(rack.length===height)break;
      }
      if(cols>2 && rack.length===height-1 && rack.length){
        const last=rack.slice().sort((a,b)=>b.y-a.y)[0];
        const tail=points.filter(p=>!used.has(p) && p.y>last.y+pitch*.5).sort((a,b)=>a.x-b.x);
        if(tail.length===cols-1 && tail.every((p,c)=>last.cells[c] && Math.abs(p.x-last.cells[c].x)<last.dx*.4 && p.y-last.cells[c].y<pitch*2))
          rack.push({...last,y:median(tail.map(p=>p.y)),origin:tail[0],cells:[...tail,null],
            dx:(tail[cols-2].x-tail[0].x)/(cols-2),dy:(tail[cols-2].y-tail[0].y)/(cols-2),bow:0,bend:0,cost:.025});
      }
      if(rack.length!==height)continue;
      rack.sort((a,b)=>a.y-b.y);
      let cost=0,previousShift;
      for(let i=0;i<height;i++){
        const l=rack[i];
        cost+=l.cost;
        if(!i)continue;
        const prev=rack[i-1];
        const gap=l.y-prev.y;
        if(gap<pitch*.45 || gap>pitch*2.8){cost=Infinity;break;}
        // Perspective fans the edges apart smoothly. A one-column slip
        // displaces both ends together or abruptly reverses the centre drift.
        const left=(l.origin.x-prev.origin.x)/l.dx;
        const right=left+(cols-1)*(l.dx-prev.dx)/l.dx;
        const shift=(left+right)/2;
        if(Math.max(Math.abs(left),Math.abs(right))>.68 || Math.abs(shift)>.52 ||
          (previousShift!=null && Math.abs(shift-previousShift)>.43)){
          ambiguous=true;cost=Infinity;break;
        }
        previousShift=shift;
        cost+=((l.dx-prev.dx)/l.dx)**2*.03+((l.dy-prev.dy)/l.dx)**2*.03;
      }
      if(cost/height<.035 && hasExtension(rack,points,new Set(rack.flatMap(l=>l.cells)))){
        ambiguous=true;continue;
      }
      if(cost/height<.035 && (!best || cost/height<best.cost))
        best={cols,cost:cost/height,cells:rack.flatMap(l=>l.cells),lines:rack,aspect:median(points.map(p=>p.b?p.a/p.b:1))};
    }
    return best||(ambiguous?ambiguousRack:null);
  }
  // Compare homologous slots after compensating for uniform translation.
  // Near-stationary captures shifted by a whole pitch are indistinguishable
  // from losing one edge column and gaining another.
  function conflictingSlots(a,b){
    const shifts=[],vertical=[];
    for(let k=0;k<a.cells.length;k++){
      const p=a.cells[k],q=b.cells[k];
      if(!p || !q)continue;
      const pitch=a.lines[Math.floor(k/a.cols)].dx;
      shifts.push((p.x-q.x)/pitch);
      vertical.push((p.y-q.y)/pitch);
    }
    const dx=median(shifts);
    return Math.abs(dx)>.8 && Math.abs(dx-Math.round(dx))<.13 &&
      shifts.filter((x,i)=>Math.abs(x-dx)<.07 && Math.abs(vertical[i])<.06).length>shifts.length*.9;
  }
  function refineCells(fits,views,eligible,target){
    const occupied=fits.map(f=>new Set(f?.cells));
    for(let k=0;k<target;k++){
      const choices=[];
      for(const i of eligible){
        const f=fits[i],p=f.cells[k];
        if(!p)continue;
        const {dx,dy,bend,cells}=f.lines[Math.floor(k/f.cols)];
        const c=k%f.cols,t=c+bend*c*(f.cols-1-c)/(f.cols-1);
        const origin=f.lines[Math.floor(k/f.cols)].origin||cells[0],u=t/(f.cols-1);
        const x=origin.x+t*dx,y=origin.y+t*dy+(f.lines[Math.floor(k/f.cols)].bow||0)*4*u*(1-u);
        const options=views[i].pellets.filter(q=>q===p ||
          (!occupied[i].has(q) && distance(q,x,y)<.32*dx));
        choices.push({i,options:options.map(q=>({q,u:(q.x-x)/dx,v:(q.y-y)/dx}))});
      }
      for(const {i,options} of choices){
        if(options.length<2)continue;
        const quality=({q,u,v})=>{
          const support=choices.filter(frame=>frame.options.some(o=>Math.hypot(o.u-u,o.v-v)<.12)).length;
          const shape=Math.abs(Math.log((q.b?q.a/q.b:1)/fits[i].aspect));
          return Math.hypot(u,v)+.035*shape+.04*(q.glare||0)-.08*support/choices.length;
        };
        const best=options.reduce((a,b)=>quality(a)<=quality(b)?a:b).q;
        occupied[i].delete(fits[i].cells[k]);
        fits[i].cells[k]=best;
        occupied[i].add(best);
      }
    }
  }
  function fuseRack(views,eligible,excluded,target,mode){
    // Refinement is per fusion; never mutate cached per-frame geometry.
    const fits=views.map((v,i)=>{
      const f=eligible.includes(i)?fitRack(v.pellets,target):null;
      return f?{...f,cells:f.cells.slice()}:null;
    });
    const votes=new Map();
    for(const i of eligible){
      const f=fits[i];
      if(!f)continue;
      if(!votes.has(f.cols))votes.set(f.cols,[]);
      votes.get(f.cols).push(i);
    }
    const majority=[...votes.values()].find(ids=>ids.length>eligible.length/2);
    if(!majority)return null;
    if(eligible.some(i=>rackCache.get(views[i].pellets)?.get(target)===ambiguousRack))return null;
    for(let j=1;j<majority.length;j++)for(let k=0;k<j;k++){
      if(conflictingSlots(fits[majority[k]],fits[majority[j]]))return null;
    }
    refineCells(fits,views,majority,target);
    const anchorIndex=majority.reduce((a,b)=>fits[a].cost<=fits[b].cost?a:b);
    const {cols,cells,lines}=fits[anchorIndex],rows=[],autoPruned=[];
    // Project only into fixed slots. Missing anchor cells use the fitted row curve.
    const slots=cells.map((p,k)=>{
      if(p)return p;
      const l=lines[Math.floor(k/cols)],c=k%cols,t=c+l.bend*c*(cols-1-c)/(cols-1);
      const origin=l.origin||l.cells[0],u=t/(cols-1);
      return {x:origin.x+t*l.dx,y:origin.y+t*l.dy+(l.bow||0)*4*u*(1-u)};
    });
    const pitch=pitchOf(slots),dest=cloudStats(slots);
    for(const i of eligible){
      if(majority.includes(i))continue;
      fits[i]=null;
      const src=views[i].pellets;
      if(src.length<4)continue;
      const reg=fusion.register({colonies:slots},{colonies:src});
      // A missing edge row biases cloud centering. In nearly stationary shots,
      // require a strong consensus of short, consistent translations instead.
      let shift;
      if(!reg.accepted){
        const offsets=[];
        for(const q of src){
          const slot=slots.find(p=>distance(p,q.x,q.y)<pitch*.34);
          if(slot)offsets.push({x:slot.x-q.x,y:slot.y-q.y});
        }
        if(!offsets.length)continue;
        shift={x:median(offsets.map(p=>p.x)),y:median(offsets.map(p=>p.y))};
        if(offsets.filter(p=>distance(p,shift.x,shift.y)<pitch*.12).length<Math.max(6,.75*src.length))continue;
      }
      const stats=cloudStats(src),pairs=[],mapped=Array(target).fill(null),used=new Set();
      for(const q of src){
        const pt=shift?{x:q.x+shift.x,y:q.y+shift.y}:mapForward(q,stats,reg.matrix,dest);
        slots.forEach((slot,k)=>{
          const d=distance(slot,pt.x,pt.y);
          if(d<pitch*.42)pairs.push({q,k,d});
        });
      }
      for(const {q,k} of pairs.sort((a,b)=>a.d-b.d)){
        if(mapped[k] || used.has(q))continue;
        mapped[k]=q;used.add(q);
      }
      if(used.size>=Math.max(4,Math.min(target,src.length)*.5))fits[i]={cells:mapped,projected:true};
    }
    for(let k=0;k<target;k++){
      const pts=fits.map(f=>f?.cells[k]||null);
      const p=pts[anchorIndex]||pts.find(Boolean);
      if(!p)continue;
      const gridRow=1+Math.floor(k/cols),gridCol=1+k%cols;
      const seq=mode==='row'?k+1:(gridCol-1)*target/cols+gridRow;
      rows.push({...p,gridRow,gridCol,seq,id:'#'+seq,...summarize(pts.map(q=>q?.score??null)),
        viewRanks:pts.map(q=>q?.rank??null),viewWarnings:pts.map(q=>q?.warnings??null)});
    }
    // Compare discarded detections in local pitch units relative to the closest
    // occupied slot. Each view can contribute only one vote per location.
    const clusters=[];
    const registrations=fits.map((f,i)=>{
      if(!f)return eligible.includes(i)?{accepted:false,count:0,reason:'阵列配准失败'}:excluded;
      const pellets=views[i].pellets,extra=pellets.filter(p=>!f.cells.includes(p));
      const spacing=pitchOf(f.cells.filter(Boolean));
      for(const p of extra){
        const discarded={...p,viewIndex:i};autoPruned.push(discarded);
        if(!spacing)continue;
        let best=Infinity,pos;
        f.cells.forEach((q,k)=>{
          if(!q)return;
          const d=distance(q,p.x,p.y);
          if(d>=best)return;
          best=d;
          pos={x:k%cols+(p.x-q.x)/spacing,y:Math.floor(k/cols)+(p.y-q.y)/spacing};
        });
        let cluster=clusters.find(c=>!c.frames.has(i) && distance(c,pos.x,pos.y)<.28);
        if(!cluster){cluster={...pos,seq:target+clusters.length+1,frames:new Set()};clusters.push(cluster);}
        discarded.clusterSeq=cluster.seq;
        cluster.frames.add(i);
      }
      return {accepted:true,anchor:i===anchorIndex,total:pellets.length,count:pellets.length-extra.length,
        autoPruned:extra.length,autoPrunedRanks:extra.map(p=>p.rank),unmatchedRanks:extra.map(p=>p.rank),grid:true,projected:!!f.projected,rescued:0,added:0};
    });
    const accepted=registrations.filter(r=>r.accepted).length;
    const lostSupport=clusters.filter(c=>accepted>=3 && c.frames.size>=accepted*.75).length;
    const minSupport=accepted<3?1:Math.ceil(accepted/2),quarantined=rows.filter(p=>p.views<minSupport);
    for(const p of quarantined)p.viewRanks.forEach((n,i)=>{
      if(n==null)return;
      registrations[i].unmatchedRanks.push(n);registrations[i].quarantined=(registrations[i].quarantined||0)+1;
      registrations[i].count--;
    });
    return {slotCount:target,rows:rank(rows.filter(p=>p.views>=minSupport)),anchorIndex,registrations,autoPruned,quarantined,lostSupport};
  }
  function trimExcess(rows,target,accepted){
    const removed=[];
    const radiusOf=p=>Number.isFinite(p.a) && Number.isFinite(p.b)?Math.sqrt(Math.max(1,p.a*p.b)):1;
    while(target>0 && rows.length>target){
      const pitch=pitchOf(rows)||1;
      const typical=median(rows.map(radiusOf))||1;
      const theta=rackTheta(rows,pitch),cs=Math.cos(theta),sn=Math.sin(theta);
      const uv=rows.map((p,idx)=>({idx,u:p.x*cs+p.y*sn,v:-p.x*sn+p.y*cs}));
      const rowGroups=clusterAxis(uv,'v',pitch*.42),colGroups=clusterAxis(uv,'u',pitch*.42);
      const rowSize=new Map(),colSize=new Map();
      for(const g of rowGroups)for(const item of g)rowSize.set(item.idx,g.length);
      for(const g of colGroups)for(const item of g)colSize.set(item.idx,g.length);
      const medRow=Math.max(1,median(rowGroups.map(g=>g.length))),medCol=Math.max(1,median(colGroups.map(g=>g.length)));
      const quality=rows.map((p,i)=>{
        const ds=rows.filter((_,j)=>j!==i).map(q=>distance(p,q.x,q.y)/pitch);
        const links=ds.reduce((s,d)=>s+Math.max(0,1-Math.abs(1-d)*3),0);
        const rf=Math.min(1,(rowSize.get(i)||1)/medRow),cf=Math.min(1,(colSize.get(i)||1)/medCol);
        const gridBonus=Math.max(rf,cf)+((rf+cf)/2);
        return (accepted>=3 && p.views>=accepted*.75?100:0)+links+gridBonus+2*(p.views||1)/Math.max(1,accepted)-Math.abs(Math.log(radiusOf(p)/typical))-
          (p.glare||0)-Math.max(0,(p.b?p.a/p.b:1)-1.5);
      });
      removed.push(...rows.splice(quality.indexOf(Math.min(...quality)),1));
    }
    return removed;
  }
  function chooseAnchor(views,expectedCount=0){
    const target=Number.isSafeInteger(expectedCount) && expectedCount>0?expectedCount:(views.length?median(views.map(v=>v.pellets.length)):0);
    // A bad preset must not trigger a quadratic all-pairs registration
    // scan. Probe representative frames, then register every frame to the
    // winning anchor in fusePeer as usual.
    const probes=views.length<=12?views.map((_,i)=>i):[0,Math.floor(views.length/2),views.length-1];
    let bestIdx=0,bestKey=[-1,-Infinity,-1,-Infinity];
    for(let i=0;i<views.length;i++){
      const pi=views[i].pellets;
      let regSum=0;
      if(pi.length>=6)for(const j of probes){
        if(i===j || (views[j].pellets.length>=6 && fusion.register({colonies:pi},{colonies:views[j].pellets}).accepted))regSum++;
      }
      const glare=pi.length?median(pi.map(p=>p.glare||0)):1;
      const key=[regSum,-Math.abs(pi.length-target),pi.length,-glare];
      if(key.some((v,k)=>v!==bestKey[k] && v>bestKey[k] && key.slice(0,k).every((x,m)=>x===bestKey[m]))){
        bestIdx=i;bestKey=key;
      }
    }
    return bestIdx;
  }
  function fusePeer(views,orderMode='row',expectedCount=0){
    if(!views.length)return {rows:[],registrations:[],anchorIndex:-1};
    // Preserve original view indices even when a calibration failed.
    const patches=v=>v.calibration?.patches||{};
    const ref=views.reduce((a,b)=>Object.keys(patches(b)).length>Object.keys(patches(a)).length?b:a);
    const keys=Object.keys(patches(ref));
    const eligible=views.map((v,i)=>i).filter(i=>!views[i].calWarning && keys.every(k=>{
      const rgb=patches(views[i])[k]?.rgb;
      const ctx=k==='red'?{srcCal:ref.calibration,dstCal:views[i].calibration}:null;
      return rgb && sameMaterial(rgb,ref.points?.[k]?.srcRgb||patches(ref)[k].rgb,k,ctx);
    }));
    const excluded={accepted:false,count:0,reason:'色卡缺失或基准不一致，未纳入统计'};
    if(!eligible.length)return {rows:[],anchorIndex:-1,registrations:views.map(()=>excluded)};
    if(Number.isSafeInteger(expectedCount) && expectedCount>0){
      const grid=fuseRack(views,eligible,excluded,expectedCount,orderMode);
      if(grid)return grid;
    }else expectedCount=0;
    const anchorIdx=eligible[chooseAnchor(eligible.map(i=>views[i]),expectedCount)],anchor=views[anchorIdx];
    const empty=()=>views.map(()=>null);
    const rows=anchor.pellets.map(p=>({...p,viewScores:empty(),viewWarnings:empty(),viewRanks:empty()}));
    rows.forEach((r,idx)=>{
      const p=anchor.pellets[idx];
      r.viewScores[anchorIdx]=p.score;r.viewWarnings[anchorIdx]=p.warnings;r.viewRanks[anchorIdx]=p.rank;
    });
    const aStats=anchor.pellets.length>=2?cloudStats(anchor.pellets):{cx:0,cy:0,scale:1};
    const pitch=pitchOf(anchor.pellets),rescueCap=pitch>0?pitch*.55:0;
    const registrations=new Array(views.length);
    registrations[anchorIdx]={accepted:true,anchor:true,count:anchor.pellets.length,total:anchor.pellets.length,rescued:0,added:0,unmatchedRanks:[]};
    for(let v=0;v<views.length;v++){
      if(v===anchorIdx)continue;
      if(!eligible.includes(v)){registrations[v]=excluded;continue;}
      const {pellets}=views[v];
      const {matches,...info}=fusion.register({colonies:anchor.pellets},{colonies:pellets});
      if(!info.accepted){
        registrations[v]={...info,count:0,total:pellets.length,rescued:0,added:0,unmatchedRanks:[]};
        continue;
      }
      const oStats=pellets.length>=2?cloudStats(pellets):{cx:0,cy:0,scale:1};
      const seenO=new Set(),seenR=new Set();
      for(const {i,j} of matches){
        seenO.add(i);seenR.add(j);
        rows[j].viewWarnings[v]=pellets[i].warnings;
        rows[j].viewScores[v]=pellets[i].score;
        rows[j].viewRanks[v]=pellets[i].rank;
      }
      let rescued=0,added=0;
      const mapped=pellets.map(p=>mapForward(p,oStats,info.matrix,aStats));
      if(rescueCap>0){
        const cand=[];
        for(let i=0;i<pellets.length;i++)if(!seenO.has(i)){
          for(let j=0;j<rows.length;j++)if(rows[j].viewScores[v]==null && !seenR.has(j)){
            const d=distance(mapped[i],rows[j].x,rows[j].y);
            if(d<=rescueCap)cand.push({i,j,d});
          }
        }
        cand.sort((a,b)=>a.d-b.d);
        for(const {i,j} of cand){
          if(seenO.has(i) || seenR.has(j) || rows[j].viewScores[v]!=null)continue;
          seenO.add(i);seenR.add(j);rescued++;
          rows[j].viewWarnings[v]=pellets[i].warnings;
          rows[j].viewScores[v]=pellets[i].score;
          rows[j].viewRanks[v]=pellets[i].rank;
        }
      }
      const minJoin=pitch>0?pitch*.4:12;
      for(let i=0;i<pellets.length;i++)if(!seenO.has(i)){
        const pt=mapped[i];
        if(rows.some(r=>distance(pt,r.x,r.y)<=minJoin))continue;
        seenO.add(i);added++;
        const entry={...pellets[i],x:pt.x,y:pt.y,fromUnion:true,viewScores:empty(),viewWarnings:empty(),viewRanks:empty()};
        entry.viewScores[v]=pellets[i].score;entry.viewWarnings[v]=pellets[i].warnings;entry.viewRanks[v]=pellets[i].rank;
        rows.push(entry);
      }
      const unmatchedRanks=pellets.filter((_,i)=>!seenO.has(i)).map(p=>p.rank);
      registrations[v]={...info,count:matches.length+rescued,total:pellets.length,rescued,added,unmatchedRanks};
    }
    const accepted=registrations.filter(r=>r.accepted).length;
    // Require corroboration before assigning any spatial numbers, including
    // when the chosen anchor itself contains the spurious point.
    const measured=rows.map(p=>({...p,...summarize(p.viewScores)}));
    const minSupport=accepted<3?1:Math.ceil(accepted/2);
    const quarantined=measured.filter(p=>p.views<minSupport);
    const cleanRows=measured.filter(p=>p.views>=minSupport)
      .map(({fromUnion,...p})=>p);
    for(const p of quarantined)p.viewRanks.forEach((rank,i)=>{
      if(rank==null)return;
      const reg=registrations[i];
      reg.unmatchedRanks.push(rank);
      reg.quarantined=(reg.quarantined||0)+1;
    });
    const autoPruned=trimExcess(cleanRows,expectedCount,accepted);
    for(const p of autoPruned)p.viewRanks.forEach((rank,i)=>{
      if(rank==null)return;
      const reg=registrations[i];
      reg.unmatchedRanks.push(rank);
      reg.autoPruned=(reg.autoPruned||0)+1;
      reg.count=Math.max(0,reg.count-1);
      (reg.autoPrunedRanks??=[]).push(rank);
    });
    const ordered=spatialOrder(cleanRows,orderMode).map(p=>({...p,id:'#'+p.seq}));
    const lostSupport=autoPruned.filter(p=>accepted>=3 && p.views>=accepted*.75).length;
    return {lostSupport,fallback:expectedCount>0,rows:rank(ordered),registrations,anchorIndex:anchorIdx,quarantined,autoPruned};
  }
  function fuse(views,options={}){
    if(options?.peer)return fusePeer(views,options.orderMode||'row',options.expectedCount||0);
    const [first,...others]=views;
    if(!first)return {rows:[],registrations:[]};
    const rows=first.pellets.map(p=>({...p,viewScores:[p.score,...others.map(()=>null)],
      viewWarnings:[p.warnings,...others.map(()=>null)],viewRanks:[p.rank,...others.map(()=>null)]}));
    // Reuse only the plate module's geometric point-cloud registration.
    // EP scores, identifiers, quality and statistics stay independent.
    const registrations=others.map(({pellets},v)=>{
      const {matches,...info}=fusion.register({colonies:first.pellets},{colonies:pellets});
      const seen=new Set();
      for(const {i,j} of matches){
        seen.add(i);
        rows[j].viewWarnings[v+1]=pellets[i].warnings;
        rows[j].viewScores[v+1]=pellets[i].score;
        rows[j].viewRanks[v+1]=pellets[i].rank;
      }
      const unmatchedRanks=info.accepted?pellets.filter((_,i)=>!seen.has(i)).map(p=>p.rank):[];
      return {...info,count:matches.length,total:pellets.length,unmatchedRanks};
    });
    return {rows:rank(rows.map(p=>({...p,...summarize(p.viewScores)}))),registrations};
  }

  function queue(){
    let pending=[];
    const saved=[];
    function finish(){
      if(!pending.length)return;
      const {id,target}=pending[0];
      const tube={id,target,readings:pending,...summarize(pending.map(r=>r.score))};
      saved.push(tube);pending=[];
      return tube;
    }
    function confirm(id,target,reading){
      id=id.trim();
      if(!id || saved.some(t=>t.id===id))throw Error('请填写未使用的管号');
      if(!Number.isSafeInteger(target) || target<1)throw Error('每管次数须为正整数');
      if(!Number.isFinite(reading?.score))throw Error('请将沉淀对准靶心');
      if(pending.length && (pending[0].id!==id || pending[0].target!==target))throw Error('请先完成当前管');
      pending.push({...reading,id,target});
      if(pending.length===target)return finish();
    }
    function undo(){
      if(!pending.length && saved.length)pending=saved.pop().readings.slice();
      return pending.pop();
    }
    function next(){
      const last=saved[saved.length-1]?.id||'EP-000';
      const [,prefix,digits]=last.match(/^(.*?)(\d+)$/)||[null,last+'-','000'];
      let n=Number(digits),id;
      if(!Number.isSafeInteger(n+saved.length+1))return last+'-1';
      do{id=prefix+String(++n).padStart(digits.length,'0');}while(saved.some(t=>t.id===id));
      return id;
    }
    return {confirm,finish,undo,next,get pending(){return pending.slice();},get rows(){return rank(saved.slice());}};
  }

  // Apply per-observation decisions to cached correspondences. No decoding,
  // detection, patch tracking or registration is performed on this path.
  function correctFusion(base,views){
    // rank on a detection is an immutable matching key. Only viewRanks in
    // the public rows are dense ranks among the surviving observations.
    const matches=(p,list)=>list?.some(q=>distance(p,q.x,q.y)<=q.r);
    const active=views.map((v,i)=>{
      const points=new Map();
      if(base.registrations[i]?.accepted){
        for(const p of v.allPellets||v.pellets)if(!matches(p,v.pruned))
          points.set(p.rank,{p,forced:!!matches(p,v.kept)});
      }
      return points;
    });
    const count=active.filter(m=>m.size).length,minSupport=count<3?1:Math.ceil(count/2);
    const rows=[],quarantined=[],autoPruned=[],used=views.map(()=>new Set());
    const empty=()=>views.map(()=>null);
    const candidates=[...base.rows,...(base.quarantined||[])];
    let next=Math.max(base.slotCount||0,...candidates.map(p=>p.seq||0));
    // Reserve IDs even for hidden candidates. Never allocate from the maximum
    // visible number, which changes with each deletion and restoration.
    const extras=new Map();
    for(const p of base.autoPruned||[]){
      const seq=p.clusterSeq||++next;
      if(!extras.has(seq))extras.set(seq,{...p,seq,viewRanks:empty()});
      const r=extras.get(seq);
      if(p.viewIndex!=null)r.viewRanks[p.viewIndex]=p.rank;
      else r.viewRanks=p.viewRanks.slice();
    }
    for(const r of [...candidates,...extras.values()]){
      const extra=extras.get(r.seq)===r;
      const sourceRanks=empty(),viewScores=empty(),viewWarnings=empty(),pending=empty();
      let manualKeep=false;
      r.viewRanks.forEach((n,i)=>{
        const hit=active[i].get(n);
        if(!hit)return;
        if(extra && !hit.forced){pending[i]=n;return;}
        sourceRanks[i]=n;viewScores[i]=hit.p.score;viewWarnings[i]=hit.p.warnings;
        manualKeep ||= hit.forced;
      });
      if(pending.some(n=>n!=null))autoPruned.push({...r,viewRanks:pending});
      const seq=r.seq||++next;
      if(!sourceRanks.some(n=>n!=null))continue;
      const row={...r,...summarize(viewScores),sourceRanks,viewRanks:sourceRanks.slice(),viewWarnings,manualKeep};
      if(!manualKeep && row.views<minSupport){quarantined.push(row);continue;}
      rows.push({...row,seq,id:'#'+seq});
      sourceRanks.forEach((n,i)=>{if(n!=null)used[i].add(n);});
    }
    const ranks=used.map(set=>new Map([...set].sort((a,b)=>a-b).map((n,i)=>[n,i+1])));
    for(const row of rows)row.viewRanks=row.sourceRanks.map((n,i)=>ranks[i].get(n)??null);
    const registrations=base.registrations.map((r,i)=>{
      if(!r.accepted)return r;
      const unmatchedRanks=[...active[i].keys()].filter(n=>!used[i].has(n));
      const pruned=autoPruned.map(p=>p.viewRanks[i]).filter(n=>n!=null);
      return {...r,accepted:active[i].size>0,reason:active[i].size?r.reason:'本图已无有效观测',
        total:active[i].size,count:used[i].size,unmatchedRanks,autoPruned:pruned.length,autoPrunedRanks:pruned,
        quarantined:quarantined.filter(p=>p.viewRanks[i]!=null).length};
    });
    return {...base,rows:rank(rows),autoPruned,quarantined,registrations};
  }

  function missingViews(row){
    if(row.readings)return [];
    return row.viewScores.map((v,i)=>v==null?'图'+(i+1):null).filter(Boolean);
  }
  function rackTheta(rows,pitch){
    const links=[];
    for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
      const dx=rows[j].x-rows[i].x,dy=rows[j].y-rows[i].y,d=Math.hypot(dx,dy);
      if(d>0 && d<=pitch*1.55 && Math.abs(dx)>Math.abs(dy))links.push(dx>0?[dx,dy]:[-dx,-dy]);
    }
    return links.length>=3?Math.atan2(median(links.map(l=>l[1])),median(links.map(l=>l[0]))):0;
  }
  function clusterAxis(items,key,gap){
    const sorted=items.slice().sort((a,b)=>a[key]-b[key]);
    const groups=[];
    for(const item of sorted){
      const cur=groups[groups.length-1];
      if(!cur || item[key]-cur[cur.length-1][key]>gap)groups.push([item]);
      else cur.push(item);
    }
    return groups;
  }
  function spatialOrder(rows,mode='row'){
    if(!rows?.length)return [];
    if(rows.length===1)return [{...rows[0],seq:1,gridRow:1,gridCol:1}];
    const fit=rows.length>=12?fitRack(rows,rows.length):null;
    if(fit && fit.cells.every(Boolean)){
      const height=rows.length/fit.cols;
      return fit.cells.map((p,k)=>({...p,gridRow:1+Math.floor(k/fit.cols),gridCol:1+k%fit.cols,
        seq:mode==='row'?k+1:(k%fit.cols)*height+1+Math.floor(k/fit.cols)})).sort((a,b)=>a.seq-b.seq);
    }
    const pitch=pitchOf(rows)||1;
    const theta=rackTheta(rows,pitch),cs=Math.cos(theta),sn=Math.sin(theta);
    const pts=rows.map(r=>({row:r,u:r.x*cs+r.y*sn,v:-r.x*sn+r.y*cs}));
    const gridRows=clusterAxis(pts,'v',pitch*.45);
    const tagged=[];
    gridRows.forEach((line,r)=>{
      line.sort((a,b)=>a.u-b.u);
      line.forEach((item,c)=>tagged.push({...item.row,gridRow:r+1,gridCol:c+1}));
    });
    tagged.sort((a,b)=>mode==='row'?(a.gridRow-b.gridRow || a.gridCol-b.gridCol):(a.gridCol-b.gridCol || a.gridRow-b.gridRow));
    return tagged.map((item,i)=>({...item,seq:i+1}));
  }
  // Lock the first saved layout. Only one observation can occupy each
  // slot. For symmetric racks require the same orientation in the frame.
  function alignReplicate(template,items){
    if(!template?.length)return items;
    checkSeq(template);checkSeq(items);
    if(!items.length || !template.concat(items).every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))return null;
    const reg=fusion.register({colonies:template},{colonies:items});
    const pitch=pitchOf(template)||12;
    const a=cloudStats(template),b=cloudStats(items);
    let projected=items;
    if(reg.accepted && Math.min(reg.angle,360-reg.angle)>=35)return null;
    if(reg.accepted){
      projected=items.map(p=>mapForward(p,b,reg.matrix,a));
    }else if(template.length>=6 && items.length>=6){
      // Different camera distances between runs change the rack pitch.
      // Estimate translation from the central cloud, ignoring detached specks.
      const step=pitchOf(items);
      const core=items.filter(p=>items.some(q=>q!==p && distance(p,q.x,q.y)<step*1.8));
      if(!step || core.length<4)return null;
      const center=cloudStats(core);
      const rms=(list,c,k)=>Math.sqrt(list.reduce((s,p)=>s+(p[k]-c[k==='x'?'cx':'cy'])**2,0)/list.length);
      const ratio=k=>{
        const scale=rms(template,a,k)/rms(core,center,k);
        return Number.isFinite(scale) && scale>0?scale:1;
      };
      const sx=ratio('x'),sy=ratio('y');
      const normalized=items.map(p=>({x:a.cx+(p.x-center.cx)*sx,y:a.cy+(p.y-center.cy)*sy}));
      const support=cloud=>template.filter(slot=>cloud.some(p=>distance(p,slot.x,slot.y)<pitch*.32)).length;
      if(support(normalized)>support(items))projected=normalized;
    }
    // Perspective can enlarge the front row. Keep each search radius below
    // half its own nearest slot distance, even when pitches are nonuniform.
    const radii=template.map(slot=>.42*Math.min(pitch*1.25,
      ...template.filter(q=>q!==slot).map(q=>distance(q,slot.x,slot.y))));
    const candidates=[];
    projected.forEach((p,i)=>template.forEach((slot,j)=>{
      const d=distance(p,slot.x,slot.y);
      if(d<radii[j])candidates.push({i,j,d});
    }));
    const used=new Set(),slots=new Set(),out=[];
    for(const {i,j} of candidates.sort((a,b)=>a.d-b.d)){
      if(used.has(i)||slots.has(j))continue;
      const {seq,gridRow,gridCol}=template[j];
      out.push({...items[i],seq,gridRow,gridCol,id:'#'+seq});
      used.add(i);slots.add(j);
    }
    return out.length>=Math.ceil(template.length*.6)?out.sort((a,b)=>a.seq-b.seq):null;
  }
  function chartStats(rows){
    const scores=(rows||[]).map(r=>r.score).filter(Number.isFinite);
    if(!scores.length)return {n:0,median:null,mean:null,min:null,max:null};
    const mean=scores.reduce((s,v)=>s+v,0)/scores.length;
    return {n:scores.length,median:median(scores),mean,min:Math.min(...scores),max:Math.max(...scores)};
  }
  function csvLine(cells){
    const escape=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
    return cells.map(escape).join(',');
  }
  function safeCellId(id){return /^[=+@-]/.test(String(id))?"'"+id:id;}
  function checkSeq(rows){
    const seen=new Set();
    for(const {seq} of rows){
      if(!Number.isSafeInteger(seq) || seq<1 || seen.has(seq))throw Error('管位顺位缺失或重复，请核对布局。');
      seen.add(seq);
    }
  }
  function checkReplicates(list){
    for(const r of list){
      checkSeq(r.items||[]);
      if(r.layout)checkSeq(r.layout);
    }
  }
  function csv(rows,labels={}){
    if(rows.some(p=>p.seq!=null))checkSeq(rows);
    const count=rows.reduce((max,r)=>Math.max(max,r.views,r.viewScores.length),0);
    const header=['排名','管号','红度中位数','极差','有效次数','目标次数或总图数','缺失图','X','Y'];
    for(let i=1;i<=count;i++)header.push('第'+i+'次红度','第'+i+'次图内排名','第'+i+'次提示');
    const lines=rows.map(r=>{
      const custom=typeof labels?.[r.seq]==='string'?labels[r.seq].trim():'';
      const display=custom?custom+' ('+r.id+')':r.id;
      const line=[r.rank,safeCellId(display),r.score,r.spread,r.views,r.target??r.viewScores.length,missingViews(r).join('、'),r.x,r.y];
      for(let i=0;i<count;i++)line.push(r.viewScores[i],r.viewRanks?.[i],(r.readings?.[i]?.warnings||r.viewWarnings?.[i])?.join('、'));
      return line;
    });
    return '\uFEFF'+[header,...lines].map(csvLine).join('\r\n');
  }
  const LABEL_DELIMS={
    newline:{label:'换行',re:/\r?\n+/},
    tab:{label:'制表符 (Tab)',re:/[\t\r\n]+/},
    comma:{label:'逗号 (, / ，)',re:/[,，\r\n]+/},
    dunhao:{label:'顿号 (、)',re:/[、\r\n]+/},
    semi:{label:'分号 (; / ；)',re:/[;；\r\n]+/},
    pipe:{label:'竖线 (|)',re:/[|\r\n]+/},
    space:{label:'空格',re:/[\s\u3000]+/},
    slash:{label:'斜杠 (/)',re:/[\/\r\n]+/},
    underscore:{label:'下划线 (_)',re:/[_]+/},
    hyphen:{label:'连字符 (-)',re:/[-]+/}
  };
  function detectLabelDelimiter(text){
    const raw=String(text??'').trim();
    if(!raw)return {key:null,label:'未输入',re:null};
    const lines=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(lines.length>=2){
      const inlineSpecs=[
        ['tab',/\t/g,'Tab + 换行'],
        ['comma',/[,，]/g,'逗号 + 换行'],
        ['dunhao',/、/g,'顿号 + 换行'],
        ['semi',/[;；]/g,'分号 + 换行'],
        ['pipe',/\|/g,'竖线 + 换行']
      ];
      for(const [key,probe,label] of inlineSpecs){
        const hits=raw.match(probe)?.length||0;
        if(hits>=lines.length)return {key,label,re:LABEL_DELIMS[key].re};
      }
      return {key:'newline',label:'换行',re:LABEL_DELIMS.newline.re};
    }
    const line=lines[0];
    for(const key of ['tab','comma','dunhao','semi','pipe','space','slash']){
      const spec=LABEL_DELIMS[key];
      const parts=line.split(spec.re).map(s=>s.trim()).filter(Boolean);
      if(parts.length>=2)return {key,label:spec.label,re:spec.re};
    }
    for(const key of ['underscore','hyphen']){
      const spec=LABEL_DELIMS[key];
      const parts=line.split(spec.re).map(s=>s.trim()).filter(Boolean);
      if(parts.length>=3)return {key,label:spec.label,re:spec.re};
    }
    return {key:'single',label:'单个编号',re:null};
  }
  function parseBatchLabels(text,seqs=[],options={}){
    const raw=String(text??'').trim();
    if(!raw)return {delimiterKey:null,delimiterLabel:'未输入',items:[],assignments:[],overflow:0};
    const mode=options.delimiter||'auto';
    const picked=mode==='auto'?detectLabelDelimiter(raw):
      (LABEL_DELIMS[mode]?{key:mode,...LABEL_DELIMS[mode]}:detectLabelDelimiter(raw));
    const maxLen=Number.isFinite(options.maxLength)?options.maxLength:32;
    const items=(picked.re?raw.split(picked.re):[raw]).map(s=>s.trim().slice(0,maxLen)).filter(Boolean);
    const ordered=(seqs||[]).slice().sort((a,b)=>a-b);
    const startSeq=Number.isFinite(Number(options.startSeq))?Math.max(1,Math.round(Number(options.startSeq))):1;
    const startIdx=ordered.findIndex(s=>s>=startSeq);
    const targetSeqs=startIdx>=0?ordered.slice(startIdx):[];
    const assignments=items.slice(0,targetSeqs.length).map((name,i)=>({seq:targetSeqs[i],name}));
    const overflow=Math.max(0,items.length-targetSeqs.length);
    return {delimiterKey:picked.key,delimiterLabel:picked.label,items,assignments,overflow};
  }
  // Exact two-sided Student's t-test via regularized incomplete beta function.
  function lgamma(z){
    const c=[76.18009172947146,-86.50532032941677,24.01409824083091,
      -1.231739572450155,.001208650973866179,-5.395239384953e-6];
    let y=z,tmp=z+5.5-(z+.5)*Math.log(z+5.5),ser=1.000000000190015;
    for(let j=0;j<6;j++)ser+=c[j]/++y;
    return -tmp+Math.log(2.5066282746310005*ser/z);
  }
  function betacf(a,b,x){
    const qab=a+b,qap=a+1,qam=a-1,fpMin=1e-30;
    let c=1,d=1-qab*x/qap;
    if(Math.abs(d)<fpMin)d=fpMin;
    d=1/d;
    let h=d;
    for(let m=1;m<=200;m++){
      const m2=2*m;
      let aa=m*(b-m)*x/((qam+m2)*(a+m2));
      d=1+aa*d;if(Math.abs(d)<fpMin)d=fpMin;
      c=1+aa/c;if(Math.abs(c)<fpMin)c=fpMin;
      d=1/d;h*=d*c;
      aa=-(a+m)*(qab+m)*x/((a+m2)*(qap+m2));
      d=1+aa*d;if(Math.abs(d)<fpMin)d=fpMin;
      c=1+aa/c;if(Math.abs(c)<fpMin)c=fpMin;
      d=1/d;
      const del=d*c;
      h*=del;
      if(Math.abs(del-1)<3e-12)break;
    }
    return h;
  }
  function tTwoSidedP(t,df){
    if(!Number.isFinite(t))return 0;
    if(!(df>0))return null;
    const x=df/(df+t*t),a=df/2,b=.5;
    if(x<=0)return 0;
    if(x>=1)return 1;
    const bt=Math.exp(lgamma(a+b)-lgamma(a)-lgamma(b)+a*Math.log(x)+b*Math.log(1-x));
    return x<(a+1)/(a+b+2)?bt*betacf(a,b,x)/a:1-bt*betacf(b,a,1-x)/b;
  }
  function sampleStats(values){
    const n=values.length;
    if(!n)return {n:0,mean:null,median:null,sd:null,sem:null};
    const mean=values.reduce((s,v)=>s+v,0)/n;
    const sd=n>=2?Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/(n-1)):0;
    return {n,mean,median:median(values),sd,sem:n>=2?sd/Math.sqrt(n):0};
  }
  function compareScores(aScores,bScores,method){
    if(method==='paired'){
      const diffs=[];
      for(let i=0;i<Math.min(aScores.length,bScores.length);i++)
        if(Number.isFinite(aScores[i]) && Number.isFinite(bScores[i]))diffs.push(aScores[i]-bScores[i]);
      const st=sampleStats(diffs),result={pairs:diffs.length,diff:st.mean};
      if(st.n<2)return {...result,diagnostic:'有效配对不足'};
      if(st.sd<=Number.EPSILON*Math.max(1,...diffs.map(Math.abs))*8)return {...result,diagnostic:'配对差零方差'};
      const t=st.mean/st.sem;
      return {...result,t,df:st.n-1,p:tTwoSidedP(t,st.n-1)};
    }
    const va=aScores.filter(Number.isFinite),vb=bScores.filter(Number.isFinite);
    if(va.length<2 || vb.length<2)return null;
    const sa=sampleStats(va),sb=sampleStats(vb),vaV=sa.sd*sa.sd/sa.n,vbV=sb.sd*sb.sd/sb.n,se2=vaV+vbV;
    if(se2===0 || (new Set(va).size===1 && new Set(vb).size===1))return {diagnostic:'两组零方差'};
    const t=(sa.mean-sb.mean)/Math.sqrt(se2);
    const df=(se2*se2)/((vaV*vaV)/(va.length-1)+(vbV*vbV)/(vb.length-1));
    return {t,df,p:tTwoSidedP(t,df)};
  }
  const starsOf=p=>p==null?'—':p<.0001?'****':p<.001?'***':p<.01?'**':p<.05?'*':'ns';
  function batchRanks(rep){
    const entries=[];
    for(const item of rep.items||[])if(Number.isFinite(item?.score))entries.push({seq:item.seq,score:item.score});
    entries.sort((a,b)=>b.score-a.score || a.seq-b.seq);
    const ranks=new Map();
    for(let i=0;i<entries.length;){
      let j=i+1;
      while(j<entries.length && entries[j].score===entries[i].score)j++;
      const avgRank=(i+1+j)/2;
      for(let k=i;k<j;k++)ranks.set(entries[k].seq,avgRank);
      i=j;
    }
    return {ranks,count:entries.length};
  }
  function analyzeSeries(seriesList,ctrlIdx,method){
    const statsList=seriesList.map(series=>{
      const valid=series.filter(Number.isFinite),st=sampleStats(valid);
      return {valid,n:st.n,mean:st.mean,median:st.median,sd:st.sd,sem:st.sem,
        isControl:false,diff:null,t:null,df:null,p:null,q:null,stars:'—',qStars:'—'};
    });
    if(ctrlIdx>=0 && ctrlIdx<seriesList.length){
      const ctrlSeries=seriesList[ctrlIdx],ctrlSt=statsList[ctrlIdx];
      for(let i=0;i<seriesList.length;i++){
        const st=statsList[i];
        if(i===ctrlIdx){st.isControl=true;st.diff=0;st.stars='对照';continue;}
        if(Number.isFinite(st.mean) && Number.isFinite(ctrlSt.mean))st.diff=st.mean-ctrlSt.mean;
        const res=compareScores(seriesList[i],ctrlSeries,method);
        if(res)Object.assign(st,res,{stars:starsOf(res.p)});
      }
      const tested=statsList.filter(s=>!s.isControl && Number.isFinite(s.p)).sort((a,b)=>a.p-b.p);
      let prev=1;
      for(let i=tested.length-1;i>=0;i--){
        prev=Math.min(prev,tested[i].p*tested.length/(i+1));
        tested[i].q=Math.min(1,prev);
      }
    }
    for(const st of statsList)st.qStars=starsOf(st.q);
    return statsList;
  }
  function summarizeReplicates(replicates,options={}){
    // Older callers may provide grid positions without image coordinates.
    checkReplicates(replicates||[]);
    const matchMode=options.matchMode==='name'?'name':'layout';
    const method=options.method==='paired'?'paired':'welch',labelsMap=options.labels||{};
    let reps=replicates||[],namesMap=labelsMap,extraGrid=new Map();
    if(matchMode==='name'){
      const nameSeq=new Map(),order=[];
      reps=reps.map(rep=>{
        const buckets=new Map();
        for(const item of rep.items||[]){
          const rawName=typeof item.name==='string' && item.name.trim()?item.name.trim():
            (typeof rep.labels?.[item.seq]==='string' && rep.labels[item.seq].trim()?rep.labels[item.seq].trim():
              (typeof labelsMap[item.seq]==='string' && labelsMap[item.seq].trim()?labelsMap[item.seq].trim():'#'+item.seq));
          if(!nameSeq.has(rawName)){nameSeq.set(rawName,order.length+1);order.push(rawName);}
          if(!buckets.has(rawName))buckets.set(rawName,[]);
          buckets.get(rawName).push(item);
        }
        const merged=[];
        for(const [name,list] of buckets){
          const validScores=list.map(x=>x.score).filter(Number.isFinite);
          const avgScore=validScores.length?validScores.reduce((s,v)=>s+v,0)/validScores.length:null;
          const seq=nameSeq.get(name);
          if(!extraGrid.has(seq) && list.length===1)extraGrid.set(seq,{gridRow:list[0].gridRow??null,gridCol:list[0].gridCol??null});
          merged.push({seq,name,score:avgScore,gridRow:list.length===1?(list[0].gridRow??null):null,gridCol:list.length===1?(list[0].gridCol??null):null});
        }
        return {...rep,items:merged};
      });
      namesMap=Object.fromEntries(order.map((name,idx)=>[idx+1,name]));
    }else{
      const first=replicates?.[0]?.items||[];
      const gridKey=p=>p.gridRow+','+p.gridCol;
      const grid=new Map(first.map(p=>[gridKey(p),p.seq]));
      const hasGrid=first.length && grid.size===first.length && first.every(p=>p.gridRow && p.gridCol);
      reps=reps.map(rep=>{
        if(!hasGrid || rep.layout || !rep.items?.every(p=>p.gridRow && p.gridCol))return rep;
        return {...rep,items:rep.items.filter(p=>grid.has(gridKey(p))).map(p=>({...p,seq:grid.get(gridKey(p))}))};
      });
    }
    for(const r of reps)checkSeq(r.items||[]);
    const repRanks=reps.map(batchRanks);
    const seqSet=new Set();
    for(const rep of reps)for(const item of rep.items||[])seqSet.add(item.seq);
    const seqs=Array.from(seqSet).sort((a,b)=>a-b);
    const rows=seqs.map(seq=>{
      let gridRow=extraGrid.get(seq)?.gridRow??null,gridCol=extraGrid.get(seq)?.gridCol??null;
      const scores=reps.map(rep=>{
        const hit=(rep.items||[]).find(item=>item.seq===seq);
        if(matchMode==='layout' && hit && gridRow==null){gridRow=hit.gridRow;gridCol=hit.gridCol;}
        return Number.isFinite(hit?.score)?hit.score:null;
      });
      const ranks=repRanks.map(({ranks:rMap})=>rMap.get(seq)??null);
      const custom=typeof namesMap[seq]==='string'?namesMap[seq].trim():'';
      return {seq,id:'#'+seq,name:custom||'#'+seq,gridRow,gridCol,scores,ranks};
    });
    const ctrlByName=matchMode==='name' && typeof options.controlName==='string' && options.controlName.trim()
      ?rows.findIndex(r=>r.name===options.controlName.trim()):-1;
    const ctrlSeq=options.controlSeq!=null?Number(options.controlSeq):null;
    const ctrlIdx=ctrlByName>=0?ctrlByName:(ctrlSeq!=null?rows.findIndex(r=>r.seq===ctrlSeq):-1);
    const ctrl=ctrlIdx>=0?rows[ctrlIdx]:null;
    const scoreStats=analyzeSeries(rows.map(r=>r.scores),ctrlIdx,method);
    const rankStats=analyzeSeries(rows.map(r=>r.ranks),ctrlIdx,method);
    for(let i=0;i<rows.length;i++){
      Object.assign(rows[i],scoreStats[i],{rankStats:rankStats[i]});
    }
    const batchCounts=repRanks.map(b=>b.count);
    const maxRank=batchCounts.reduce((m,n)=>Math.max(m,n),0);
    const maxTop=rows.reduce((m,r)=>Math.max(m,Number.isFinite(r.mean)?r.mean+(r.sd||0):0,...r.valid),0);
    return {replicates:reps,rows,controlSeq:ctrl?ctrl.seq:null,controlName:ctrl?ctrl.name:null,matchMode,method,maxTop,maxRank,batchCounts};
  }
  // Transpose physical tubes into replicate columns only after view fusion.
  function summarizeTubes(rows,{mode,size,labels={},controlSeq=null,controlName}={}){
    if(mode==='block' && (!Number.isSafeInteger(size)||size<1))throw Error('每组管数须为正整数');
    checkSeq(rows);
    const groups=new Map(),columns=[],names={},unassigned=[];

    for(const [i,p] of [...rows].sort((a,b)=>a.seq-b.seq).entries()){
      if((mode==='row' && !Number.isInteger(p.gridRow)) || (mode==='col' && !Number.isInteger(p.gridCol))){
        unassigned.push(p.seq);continue;
      }
      const name=mode==='row'?'第 '+p.gridRow+' 行':mode==='col'?'第 '+p.gridCol+' 列':
        mode==='block'?'样品 '+(1+Math.floor(i/size)):String(labels[p.seq]||'').trim();
      if(!name)throw Error('请用「批量改编号」为每管命名，例如 WT,WT,A,A。缺少 #'+p.seq);
      if(!groups.has(name))groups.set(name,{seq:mode==='row'?p.gridRow:mode==='col'?p.gridCol:groups.size+1,tubes:[]});
      const {seq,tubes}=groups.get(name),k=tubes.length;
      names[seq]=name;
      tubes.push(p.seq);
      if(!columns[k])columns[k]={name:'组内第 '+(k+1)+' 管',items:[]};
      columns[k].items.push({seq,score:p.score,tubeSeq:p.seq});
    }
    if(mode==='name' && controlName!=null)controlSeq=groups.get(controlName)?.seq??null;
    const result=summarizeReplicates(columns,{labels:names,controlSeq});
    const ctrl=result.rows.find(r=>r.isControl);
    for(const row of result.rows){
      if(row.n<2)row.sd=row.sem=null;
      row.tubes=groups.get(row.name).tubes;
      if(ctrl && !row.isControl && Math.min(ctrl.n,row.n)<2)row.diagnostic='每组至少需要两管';
    }
    return {...result,groupMode:mode,unassigned};
  }
  function replicateCsv(summary,options={}){
    const reps=summary?.replicates||[],rows=summary?.rows||[],method=summary?.method==='paired'?'配对t检验':'Welch t检验';
    checkSeq(rows);checkReplicates(reps);
    const byRank=options.metric==='rank' && !summary?.groupMode;
    const header=byRank
      ?['顺位','名称','行','列','平均名次','中位名次','标准差SD','标准误SEM','有效批次数','检验方法','对照顺位','名次均值差','t值','自由度','p值','q值(BH)','原始p显著性','BH q显著性','有效配对数','检验诊断',
        ...reps.map(r=>r.name+'(批内名次)'),...reps.map(r=>r.name+'(红度)')]
      :['顺位','名称','行','列','均值','中位数','标准差SD','标准误SEM','重复次数','检验方法','对照顺位','均值差','t值','自由度','p值','q值(BH)','原始p显著性','BH q显著性','有效配对数','检验诊断',
        ...reps.map(r=>r.name)];
    if(summary.groupMode){
      header[0]='样品序号';header[2]='分组方式';header[3]='管位顺序';
    }
    const lines=rows.map(r=>{
      const st=byRank?(r.rankStats||r):r;
      const tail=byRank?[...(r.ranks||[]),...(r.scores||[])]:(r.scores||[]);
      return [
        r.seq,safeCellId(r.name),summary.groupMode??r.gridRow,r.tubes?.join(" / ")??r.gridCol,
        st.mean,st.median,st.sd,st.sem,st.n,
        summary.controlSeq!=null?method:'',summary.controlSeq,st.diff,st.t,st.df,st.p,st.q,st.stars,st.qStars,st.pairs,st.diagnostic,...tail
      ];
    });
    return '\uFEFF'+[header,...lines].map(csvLine).join('\r\n');
  }
  function bundle({rows,views,registrations,replicates,labels,version,grouped}){
    if(views)checkSeq(rows);
    checkReplicates(replicates||[]);
    const entries=[];
    function record({raw,...item}){
      const file='ep-'+String(entries.length+1).padStart(4,'0')+'.png';
      entries.push({name:file,...raw});
      return {...item,file};
    }
    const report={app:'LycoScope',assetVersion:version,mode:views?'batch':'single',
      exportedAt:new Date().toISOString(),registrations,frames:views?.map(record),
      replicates:replicates?.length?replicates:undefined,labels:labels&&Object.keys(labels).length?labels:undefined,
      tubes:rows.map(({readings,...r})=>({...r,readings:readings?.map(record)}))};
    const files=[['report.csv',csv(rows,labels)],['diagnostics.json',JSON.stringify(report)]];
    if(grouped)files.push(['groups.csv',replicateCsv(grouped)]);
    for(const [name,text] of files){
      const bytes=new TextEncoder().encode(text);
      entries.push({name,blob:new Blob([bytes]),crc:session.crc32(bytes)});
    }
    return session.zip(entries);
  }
  const api={checkSeq,checkReplicates,withExpected,sameMaterial,blackMax,fitRack,correctFusion,alignReplicate,detect,calibrate,measure,fuse,queue,csv,bundle,syncPatches,autoPatches,missingViews,spatialOrder,chartStats,summarizeTubes,summarizeReplicates,replicateCsv,detectLabelDelimiter,parseBatchLabels};
  if(node)module.exports=api;
  else globalThis.EPTubes=api;
})();
