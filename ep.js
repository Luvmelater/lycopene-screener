// EP tube measurements. Geometry is estimated before sampling the unthresholded core.
(function(){
  'use strict';
  const node=typeof module==='object' && module.exports;
  const fusion=node?require('./fusion'):globalThis.ColonyFusion;
  const session=node?require('./session'):globalThis.ColonySession;
  const channels=[0,1,2];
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
    if(Math.max(...black)>120)throw Error('黑色参考过亮（当前 RGB '+fmt(black)+'，最亮通道需 ≤ 120），请点深黑色哑光纸或黑胶带');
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
    if(key==='black')return Math.max(...rgb)<=105 && chroma<=35;
    if(key==='white')return Math.min(...rgb)>=165 && chroma<=35;
    return excess(rgb)>=15 && rgb[0]-rgb[2]>=12;
  }
  // Estimate median color together with inner/border dispersion so patch
  // tracking stays centered on uniform tape instead of stopping on an edge.
  function probePatch({data,width:w,height:h},cx,cy,r,key){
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
  function matchPatch(frame,approx,key,srcRgb){
    const {width:w,height:h}=frame,r=Math.max(2,Math.round(Math.min(w,h)*.012));
    const cx=Math.round(approx.x*(w-1)),cy=Math.round(approx.y*(h-1));
    const cur=probePatch(frame,cx,cy,r,key);
    if(cur && colorDist(cur.rgb,srcRgb)<=75 && cur.innerSpread<=16 && cur.outerSpread<=24)return approx;
    const reach=Math.round(Math.max(w,h)*.08),step=Math.max(2,Math.round(r*.6));
    let bestX=cx,bestY=cy,bestScore=Infinity;
    function consider(x,y){
      const p=probePatch(frame,x,y,r,key);
      if(!p)return;
      const score=colorDist(p.rgb,srcRgb)+2.5*p.innerSpread+.5*p.outerSpread+.15*Math.hypot(x-cx,y-cy);
      if(score<bestScore){bestScore=score;bestX=x;bestY=y;}
    }
    for(let y=Math.max(r,cy-reach);y<=Math.min(h-1-r,cy+reach);y+=step)
      for(let x=Math.max(r,cx-reach);x<=Math.min(w-1-r,cx+reach);x+=step)consider(x,y);
    if(!Number.isFinite(bestScore))return approx;
    const fine=Math.max(1,Math.floor(step/3)),bx=bestX,by=bestY;
    for(let y=Math.max(r,by-step);y<=Math.min(h-1-r,by+step);y+=fine)
      for(let x=Math.max(r,bx-step);x<=Math.min(w-1-r,bx+step);x+=fine)consider(x,y);
    return {x:bestX/(w-1),y:bestY/(h-1)};
  }
  // Scan non-pellet regions for the white, black and red reference cards
  // with minimal inner/border color spread.
  function autoPatches(frame,pellets=[]){
    const {data,width:w,height:h}=frame,r=Math.max(2,Math.round(Math.min(w,h)*.012));
    const step=Math.max(3,Math.round(r*.6)),pad=Math.max(4,r+2);
    const nearPellet=(x,y)=>pellets.some(p=>distance(p,x,y)<=Math.max((p.a||r)*2.2,r*2.5));
    function findBest(key,prefilter,strictFit,costFn){
      let bx=-1,by=-1,best=Infinity,bProbe=null;
      function consider(x,y){
        if(nearPellet(x,y))return;
        const p=probePatch(frame,x,y,r,key);
        if(!p || !strictFit(p.rgb))return;
        const sc=costFn(p);
        if(sc<best){best=sc;bx=x;by=y;bProbe=p;}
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
    const white=findBest('white',
      (R,G,B)=>Math.min(R,G,B)>=185 && Math.max(R,G,B)-Math.min(R,G,B)<=28,
      c=>Math.min(...c)>=200 && chroma(c)<=22,
      p=>p.innerSpread+.6*p.outerSpread+(Math.min(...p.rgb)>=253?4:0)-.06*Math.min(248,Math.min(...p.rgb)));
    const black=findBest('black',
      (R,G,B)=>Math.max(R,G,B)<=90 && Math.max(R,G,B)-Math.min(R,G,B)<=28,
      c=>Math.max(...c)<=85 && chroma(c)<=25,
      p=>p.innerSpread+.6*p.outerSpread+.15*Math.max(...p.rgb));
    const blkG=black?black.rgb[1]:0;
    const red=findBest('red',
      (R,G,B)=>R>=110 && 100*(R-G)/R>=25 && R-B>=22,
      c=>c[0]>=120 && excess(c)>=30 && c[0]-c[2]>=30,
      p=>p.innerSpread+.6*p.outerSpread+(p.rgb[0]>=252?8:0)+(p.rgb[1]-blkG<15?16:0)-.06*Math.min(40,Math.max(0,p.rgb[1]-blkG)));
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
    const mapped={};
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
      const srcRgb=srcView?.calibration?.patches?.[key]?.rgb||samplePatch(srcFrame,p).rgb;
      mapped[key]=matchPatch(dstFrame,approx,key,srcRgb);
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
    // Apply brightness/chroma tests in the same space as the measurement.
    // Sensor clipping is checked separately on the original RGB values.
    const colors=pixels.map(c=>correct(c,calibration));
    const base=median(colors.map(c=>c[1]+c[2]))/2;
    const clean=pixels.filter((_,i)=>{
      const [r,g,b]=colors[i];
      return Math.min(r,g,b)<235 && (g+b)/2<base+Math.max(18,.14*base)
        && !(g>190 && Math.max(r,g,b)-Math.min(r,g,b)<14);
    });
    if(clean.length<Math.max(4,pixels.length*.25))return null;
    const rgb=rgbMedian(clean),normalized=correct(rgb,calibration);
    const glare=1-clean.length/pixels.length,warnings=[];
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

  function detect(frame,points={},single=false){
    const {data,width:w,height:h}=frame,side=Math.min(w,h);
    const calibration=calibrate(frame,points),{gain,black,patches}=calibration;
    const reach=single ? .24*side:Math.max(w,h);
    const left=Math.max(0,Math.floor(w/2-reach)),right=Math.min(w,Math.ceil(w/2+reach));
    const top=Math.max(0,Math.floor(h/2-reach)),bottom=Math.min(h,Math.ceil(h/2+reach));
    const mask=new Uint8Array(w*h),queue=new Int32Array((right-left)*(bottom-top));
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const i=y*w+x,k=i*4;
      const r=(data[k]-black[0])*gain[0],g=(data[k+1]-black[1])*gain[1],b=(data[k+2]-black[2])*gain[2];
      if(r>38 && r-g>=14 && r-b>=12)mask[i]=1;
    }
    const hits=[],minArea=Math.max(14,Math.round(side*side*.000035));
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
      if(e.b<1.5 || e.a>e.b*2.6 || n<.41*Math.PI*e.a*e.b)continue;
      if(single && distance(e,w/2,h/2)>.12*side)continue;
      if(Object.values(patches).some(p=>distance(p,e.x,e.y)<=e.a+p.radius))continue;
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
    return {width:w,height:h,calibration,pellets:rank(pellets)};
  }

  function summarize(values){
    const scores=values.filter(Number.isFinite);
    return {score:median(scores),spread:Math.max(...scores)-Math.min(...scores),views:scores.length,viewScores:values};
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
  function chooseAnchor(views){
    const medLen=views.length?median(views.map(v=>v.pellets.length)):0;
    let bestIdx=0,bestKey=[-1,-Infinity,-1,-Infinity];
    for(let i=0;i<views.length;i++){
      const pi=views[i].pellets;
      let regSum=0;
      if(pi.length>=6)for(let j=0;j<views.length;j++){
        if(i!==j && views[j].pellets.length>=6 && fusion.register({colonies:pi},{colonies:views[j].pellets}).accepted)regSum++;
      }
      const glare=pi.length?median(pi.map(p=>p.glare||0)):1;
      const key=[regSum,-Math.abs(pi.length-medLen),pi.length,-glare];
      if(key.some((v,k)=>v!==bestKey[k] && v>bestKey[k] && key.slice(0,k).every((x,m)=>x===bestKey[m]))){
        bestIdx=i;bestKey=key;
      }
    }
    return bestIdx;
  }
  function fusePeer(views,orderMode='row'){
    if(!views.length)return {rows:[],registrations:[],anchorIndex:-1};
    const anchorIdx=chooseAnchor(views),anchor=views[anchorIdx];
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
    const cleanRows=rows.map(({fromUnion,...p})=>({...p,fromUnion,...summarize(p.viewScores)}))
      .filter(p=>!(views.length>=3 && p.fromUnion && p.views<2))
      .map(({fromUnion,...p})=>p);
    const ordered=spatialOrder(cleanRows,orderMode).map(p=>({...p,id:'#'+p.seq}));
    return {rows:rank(ordered),registrations,anchorIndex:anchorIdx};
  }
  function fuse(views,options={}){
    if(options?.peer)return fusePeer(views,options.orderMode||'row');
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

  function missingViews(row){
    if(row.readings)return [];
    return row.viewScores.map((v,i)=>v==null?'图'+(i+1):null).filter(Boolean);
  }
  function spatialOrder(rows,mode='row'){
    if(!rows?.length)return [];
    if(rows.length===1)return [{...rows[0],seq:1,gridRow:1,gridCol:1}];
    const nn=rows.map(p=>Math.min(...rows.filter(q=>q!==p).map(q=>distance(p,q.x,q.y)))).filter(Number.isFinite);
    const pitch=nn.length?median(nn):1;
    const links=[];
    for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
      const dx=rows[j].x-rows[i].x,dy=rows[j].y-rows[i].y,d=Math.hypot(dx,dy);
      if(d>0 && d<=pitch*1.55 && Math.abs(dx)>Math.abs(dy))links.push(dx>0?[dx,dy]:[-dx,-dy]);
    }
    const theta=links.length>=3?Math.atan2(median(links.map(l=>l[1])),median(links.map(l=>l[0]))):0;
    const cs=Math.cos(theta),sn=Math.sin(theta);
    const pts=rows.map(r=>({row:r,u:r.x*cs+r.y*sn,v:-r.x*sn+r.y*cs})).sort((a,b)=>a.v-b.v);
    const gridRows=[];
    for(const item of pts){
      const cur=gridRows[gridRows.length-1];
      if(!cur || item.v-cur[cur.length-1].v>pitch*.45)gridRows.push([item]);
      else cur.push(item);
    }
    const tagged=[];
    gridRows.forEach((line,r)=>{
      line.sort((a,b)=>a.u-b.u);
      line.forEach((item,c)=>tagged.push({...item.row,gridRow:r+1,gridCol:c+1}));
    });
    tagged.sort((a,b)=>mode==='row'?(a.gridRow-b.gridRow || a.gridCol-b.gridCol):(a.gridCol-b.gridCol || a.gridRow-b.gridRow));
    return tagged.map((item,i)=>({...item,seq:i+1}));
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
  function csv(rows){
    const count=rows.reduce((max,r)=>Math.max(max,r.views,r.viewScores.length),0);
    const header=['排名','管号','红度中位数','极差','有效次数','目标次数或总图数','缺失图','X','Y'];
    for(let i=1;i<=count;i++)header.push('第'+i+'次红度','第'+i+'次图内排名','第'+i+'次提示');
    const lines=rows.map(r=>{
      const line=[r.rank,safeCellId(r.id),r.score,r.spread,r.views,r.target??r.viewScores.length,missingViews(r).join('、'),r.x,r.y];
      for(let i=0;i<count;i++)line.push(r.viewScores[i],r.viewRanks?.[i],(r.readings?.[i]?.warnings||r.viewWarnings?.[i])?.join('、'));
      return line;
    });
    return '\uFEFF'+[header,...lines].map(csvLine).join('\r\n');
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
      if(diffs.length<2)return null;
      const st=sampleStats(diffs),t=st.sem===0?(st.mean===0?0:Math.sign(st.mean)*Infinity):st.mean/st.sem;
      return {t,df:diffs.length-1,p:st.sem===0?(st.mean===0?1:0):tTwoSidedP(t,diffs.length-1),pairs:diffs.length};
    }
    const va=aScores.filter(Number.isFinite),vb=bScores.filter(Number.isFinite);
    if(va.length<2 || vb.length<2)return null;
    const sa=sampleStats(va),sb=sampleStats(vb),vaV=sa.sd*sa.sd/sa.n,vbV=sb.sd*sb.sd/sb.n,se2=vaV+vbV;
    if(se2===0)return {t:sa.mean===sb.mean?0:Math.sign(sa.mean-sb.mean)*Infinity,df:va.length+vb.length-2,p:sa.mean===sb.mean?1:0};
    const t=(sa.mean-sb.mean)/Math.sqrt(se2);
    const df=(se2*se2)/((vaV*vaV)/(va.length-1)+(vbV*vbV)/(vb.length-1));
    return {t,df,p:tTwoSidedP(t,df)};
  }
  const starsOf=p=>p==null?'—':p<.0001?'****':p<.001?'***':p<.01?'**':p<.05?'*':'ns';
  function summarizeReplicates(replicates,options={}){
    const reps=replicates||[],method=options.method==='paired'?'paired':'welch',labelsMap=options.labels||{};
    const seqSet=new Set();
    for(const rep of reps)for(const item of rep.items||[])seqSet.add(item.seq);
    const seqs=Array.from(seqSet).sort((a,b)=>a-b);
    const rows=seqs.map(seq=>{
      let gridRow=null,gridCol=null;
      const scores=reps.map(rep=>{
        const hit=(rep.items||[]).find(item=>item.seq===seq);
        if(hit && gridRow==null){gridRow=hit.gridRow;gridCol=hit.gridCol;}
        return Number.isFinite(hit?.score)?hit.score:null;
      });
      const valid=scores.filter(Number.isFinite),st=sampleStats(valid);
      const custom=typeof labelsMap[seq]==='string'?labelsMap[seq].trim():'';
      return {seq,id:'#'+seq,name:custom||'#'+seq,gridRow,gridCol,scores,valid,
        n:st.n,mean:st.mean,median:st.median,sd:st.sd,sem:st.sem,
        isControl:false,diff:null,t:null,df:null,p:null,q:null,stars:'—'};
    });
    const ctrlSeq=options.controlSeq!=null?Number(options.controlSeq):null;
    const ctrl=rows.find(r=>r.seq===ctrlSeq)||null;
    if(ctrl){
      for(const row of rows){
        if(row===ctrl){row.isControl=true;row.diff=0;row.stars='对照';continue;}
        if(Number.isFinite(row.mean) && Number.isFinite(ctrl.mean))row.diff=row.mean-ctrl.mean;
        const res=compareScores(row.scores,ctrl.scores,method);
        if(res){row.t=res.t;row.df=res.df;row.p=res.p;row.stars=starsOf(res.p);}
      }
      const tested=rows.filter(r=>!r.isControl && Number.isFinite(r.p)).sort((a,b)=>a.p-b.p);
      let prev=1;
      for(let i=tested.length-1;i>=0;i--){
        prev=Math.min(prev,tested[i].p*tested.length/(i+1));
        tested[i].q=Math.min(1,prev);
      }
    }
    const maxTop=rows.reduce((m,r)=>Math.max(m,Number.isFinite(r.mean)?r.mean+(r.sd||0):0,...r.valid),0);
    return {replicates:reps,rows,controlSeq:ctrl?ctrl.seq:null,method,maxTop};
  }
  function replicateCsv(summary){
    const reps=summary?.replicates||[],rows=summary?.rows||[],method=summary?.method==='paired'?'配对t检验':'Welch t检验';
    const header=['顺位','名称','行','列','均值','中位数','标准差SD','标准误SEM','重复次数','检验方法','对照顺位','均值差','t值','自由度','p值','q值(BH)','显著性'];
    for(const rep of reps)header.push(rep.name);
    const lines=rows.map(r=>[
      r.seq,safeCellId(r.name),r.gridRow,r.gridCol,r.mean,r.median,r.sd,r.sem,r.n,
      summary.controlSeq!=null?method:'',summary.controlSeq,r.diff,r.t,r.df,r.p,r.q,r.stars,...r.scores
    ]);
    return '\uFEFF'+[header,...lines].map(csvLine).join('\r\n');
  }
  function bundle({rows,views,registrations,replicates,version}){
    const entries=[];
    function record({raw,...item}){
      const file='ep-'+String(entries.length+1).padStart(4,'0')+'.png';
      entries.push({name:file,...raw});
      return {...item,file};
    }
    const report={app:'LycoScope',assetVersion:version,mode:views?'batch':'single',
      exportedAt:new Date().toISOString(),registrations,frames:views?.map(record),
      replicates:replicates?.length?replicates:undefined,
      tubes:rows.map(({readings,...r})=>({...r,readings:readings?.map(record)}))};
    for(const [name,text] of [['report.csv',csv(rows)],['diagnostics.json',JSON.stringify(report)]]){
      const bytes=new TextEncoder().encode(text);
      entries.push({name,blob:new Blob([bytes]),crc:session.crc32(bytes)});
    }
    return session.zip(entries);
  }
  const api={detect,calibrate,measure,fuse,queue,csv,bundle,syncPatches,autoPatches,missingViews,spatialOrder,chartStats,summarizeReplicates,replicateCsv};
  if(node)module.exports=api;
  else globalThis.EPTubes=api;
})();
