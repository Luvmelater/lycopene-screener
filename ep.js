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
  function calibrate({data,width,height},points={}){
    const patches={},radius=Math.max(2,Math.round(Math.min(width,height)*.012));
    for(const key of ['white','black','red']){
      const p=points[key];
      if(!p)continue;
      const x=Math.round(p.x*(width-1)),y=Math.round(p.y*(height-1)),colors=[];
      for(let j=Math.max(0,y-radius);j<=Math.min(height-1,y+radius);j++)
        for(let i=Math.max(0,x-radius);i<=Math.min(width-1,x+radius);i++){
          const k=(j*width+i)*4;
          colors.push([data[k],data[k+1],data[k+2]]);
        }
      patches[key]={x,y,radius,rgb:rgbMedian(colors)};
    }
    const black=patches.black?.rgb||[0,0,0],white=patches.white?.rgb;
    if(Math.max(...black)>120)throw Error('黑色参考过亮，请重新选点');
    if(white && channels.some(i=>white[i]-black[i]<65))throw Error('白色参考偏暗，请重新选点');
    const gain=channels.map(i=>white?255/(white[i]-black[i]):1);
    const calibration={patches,black,gain,scale:1};
    if(patches.red){
      const red=correct(patches.red.rgb,calibration),value=excess(red);
      if(value<12 || red[0]-red[2]<10)throw Error('红色参考偏淡，请重新选点');
      calibration.scale=100/value;
    }
    return calibration;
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
    }
    const pellets=single?hits.slice(0,1):hits;
    pellets.forEach((p,i)=>p.id=label(i+1));
    return {width:w,height:h,calibration,pellets:rank(pellets)};
  }

  function summarize(values){
    const scores=values.filter(Number.isFinite);
    return {score:median(scores),spread:Math.max(...scores)-Math.min(...scores),views:scores.length,viewScores:values};
  }
  function fuse(views){
    const [first,...others]=views;
    if(!first)return {rows:[],registrations:[]};
    const rows=first.pellets.map(p=>({...p,viewScores:[p.score,...others.map(()=>null)],
      viewWarnings:[p.warnings,...others.map(()=>null)],viewRanks:[p.rank,...others.map(()=>null)]}));
    // Reuse only the plate module's geometric point-cloud registration.
    // EP scores, identifiers, quality and statistics stay independent.
    const registrations=others.map(({pellets},v)=>{
      const {matches,...info}=fusion.register({colonies:first.pellets},{colonies:pellets});
      for(const {i,j} of matches){
        rows[j].viewWarnings[v+1]=pellets[i].warnings;
        rows[j].viewScores[v+1]=pellets[i].score;
        rows[j].viewRanks[v+1]=pellets[i].rank;
      }
      return {...info,count:matches.length};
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

  function csv(rows){
    const count=rows.reduce((max,r)=>Math.max(max,r.views,r.viewScores.length),0);
    const header=['排名','管号','红度中位数','极差','有效次数','目标次数或总图数','X','Y'];
    for(let i=1;i<=count;i++)header.push('第'+i+'次红度','第'+i+'次图内排名','第'+i+'次提示');
    const lines=rows.map(r=>{
      const id=/^[=+@-]/.test(r.id)?"'"+r.id:r.id;
      const line=[r.rank,id,r.score,r.spread,r.views,r.target??r.viewScores.length,r.x,r.y];
      for(let i=0;i<count;i++)line.push(r.viewScores[i],r.viewRanks?.[i],(r.readings?.[i]?.warnings||r.viewWarnings?.[i])?.join('、'));
      return line;
    });
    const escape=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
    return '\uFEFF'+[header,...lines].map(line=>line.map(escape).join(',')).join('\r\n');
  }
  function bundle({rows,views,registrations,version}){
    const entries=[];
    function record({raw,...item}){
      const file='ep-'+String(entries.length+1).padStart(4,'0')+'.png';
      entries.push({name:file,...raw});
      return {...item,file};
    }
    const report={app:'LycoScope',assetVersion:version,mode:views?'batch':'single',
      exportedAt:new Date().toISOString(),registrations,frames:views?.map(record),
      tubes:rows.map(({readings,...r})=>({...r,readings:readings?.map(record)}))};
    for(const [name,text] of [['report.csv',csv(rows)],['diagnostics.json',JSON.stringify(report)]]){
      const bytes=new TextEncoder().encode(text);
      entries.push({name,blob:new Blob([bytes]),crc:session.crc32(bytes)});
    }
    return session.zip(entries);
  }
  const api={detect,calibrate,measure,fuse,queue,csv,bundle};
  if(node)module.exports=api;
  else globalThis.EPTubes=api;
})();
