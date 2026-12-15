(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const icons = {
    layers:'M2 8l10-5 10 5-10 5z M2 12l10 5 10-5 M2 16l10 5 10-5',
    theme:'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
    plus:'M5 12h14 M12 5v14', minus:'M5 12h14', next:'M9 5l7 7-7 7',
    check:'M4 12l5 5L20 6', undo:'M9 5l-6 6 6 6 M3 11h11a6 6 0 0 1 6 6v2',
    photo:'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    layout:'M3 4h18v16H3z M9 4v16 M9 10h12', help:'M9 9a3 3 0 1 1 5.1 2.1c-1.4.9-2.1 1.4-2.1 3 M12 17h.01',
    camera:'M3 6h12v12H3z M15 10l6-3v10l-6-3', upload:'M12 16V3 M7 8l5-5 5 5 M4 16v4h16v-4',
    scan:'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M6 12h12', eye:'M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z',
    expand:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5', pointer:'M5 3l14 10-7 1-3 7z',
    plate:'M3 11v4c0 3 4 5 9 5s9-2 9-5v-4 M3 11c0-3 4-5 9-5s9 2 9 5-4 5-9 5-9-2-9-5Z M9 10h.02 M14 12h.02',
    sliders:'M4 6h7m4 0h5 M4 12h2m4 0h10 M4 18h10m4 0h2 M11 4v4 M7 10v4 M15 16v4',
    reset:'M4 10a8 8 0 1 1 1 7 M4 4v6h6', rank:'M3 20h18 M5 17v-5h3v5 M11 17V5h3v12 M17 17V9h3v8',
    sort:'M7 4v15m-3-3 3 3 3-3 M13 6h7 M13 11h5 M13 16h3',
    file:'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 16h6', image:'M3 4h18v16H3z M4 17l5-6 4 4 3-3 5 5 M16 8h.1',
    target:'M12 2v4m0 12v4M2 12h4m12 0h4', info:'M12 11v6 M12 7h.01', close:'M5 5l14 14 M19 5L5 19'
  };
  for (const el of document.querySelectorAll('[data-icon]')) {
    const key = el.dataset.icon;
    const circles = {help:'<circle cx="12" cy="12" r="9"/>',eye:'<circle cx="12" cy="12" r="3"/>',target:'<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/>',info:'<circle cx="12" cy="12" r="9"/>'};
    el.outerHTML = '<svg aria-hidden="true" class="ico" viewBox="0 0 24 24">'+(circles[key]||'')+'<path d="'+icons[key]+'"/></svg>';
  }
  const config = {...ColonyDetector.defaults};
  const fields = [
    ['threshold','对比阈值',4,65,1,''],['circularity','最小圆度',0.35,0.98,0.01,''],
    ['minArea','最小面积',4,500,1,' px²'],['maxArea','最大面积',30,8000,10,' px²']
  ];
  const ranges = new Map();
  for (const [key,label,min,max,step,unit] of fields) {
    const el=document.createElement('div');
    el.className='param';
    el.innerHTML='<label for="'+key+'">'+label+'<output for="'+key+'"></output></label><input type="range" id="'+key+'">';
    $('params').append(el);
    const input=$(key), output=el.querySelector('output');
    Object.assign(input,{min,max,step});
    const sync=()=>{ input.value=config[key]; output.textContent=(step<1?config[key].toFixed(2):config[key])+unit; };
    ranges.set(key,sync); sync();
    input.addEventListener('input',()=>{
      config[key]=Number(input.value);
      if (config.minArea>config.maxArea) {
        if(key==='minArea') config.maxArea=Math.ceil(config.minArea/10)*10;
        else config.minArea=config.maxArea;
      }
      ranges.forEach(fn=>fn()); requestAnalysis();
    });
  }

  const plate=$('plate'), ctx=plate.getContext('2d');
  const base=document.createElement('canvas'), baseCtx=base.getContext('2d');
  const capture=document.createElement('canvas'), captureCtx=capture.getContext('2d',{willReadFrequently:true});
  const video=$('video');
  const {maxViews,maxSession}=ColonyFusion;
  const session=ColonySession;
  let report=null,failedPhotos=[],sharing=false;
  const shareHint='包含全部未标注工作图、诊断 JSON 和完整 CSV。';
  const sessionPhotos=()=>[...(report?.photos||[]),...failedPhotos];
  const remaining=()=>maxSession-sessionPhotos().length;
  const roundNumber=()=>Math.max(0,...sessionPhotos().map(p=>p.round))+1;
  function liveStatus(text){
    $('liveState').textContent=(beforeLive?.append?'第 '+beforeLive.round+' 轮 · ':'')+text;
  }
  let burst=ColonyCapture.create(),registrations=[];
  $('frameCount').value=String(ColonyCapture.defaultFrames);
  $('frameCount').onchange=()=>{
    burst=ColonyCapture.create(Number($('frameCount').value));
    liveStatus('请将整皿对准镜头');
  };
  let beforeLive=null,automatic=true,previewResult=null;
  let frame=null, displayed=null, sourceName='', publishedName='', colonies=[], selected=null, pinned=false;
  let generation=0, revision=0, busy=false, queued=false, stream=null, timer=0;
  let streamRequest=false, showOverlay=true, worker=null;
  let marks=[], history=[], hiddenMarks=0;
  let stats=null, previewing=false, photos=[], publishedPhotos=[], loading=false;
  const theme=$('theme');
  function applyTheme(dark){
    document.body.setAttribute('data-theme',dark?'dark':'light');
    theme.setAttribute('aria-pressed',dark);
    theme.title=dark?'切换浅色':'切换深色';
    theme.onclick=()=>{applyTheme(!dark);try{localStorage.setItem('lyco-theme',dark?'light':'dark');}catch{}};
  }
  let preferred=window.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light';
  try{preferred=localStorage.getItem('lyco-theme')||preferred;}catch{}
  applyTheme(preferred==='dark');
  $('filter').value='all';
  $('significance').value='all';
  $('density').value='overview';
  const {formatId, annotate, findAt, csvText, statusText, significanceText, drawLoupe, restoreMarks, matchesMark} = ColonyResults;
  const rgb=c=>'rgb('+c.rgb.join(',')+')';
  const limit=(n,min,max)=>Math.min(max,Math.max(min,n));
  function notify(message='') { $('notice').textContent=message; $('notice').hidden=!message; }

  // A single pending frame bounds memory. Revisions discard superseded computations.
  // Blob workers keep offline processing responsive even under file://.
  // Fall back to the same pure function if local policy blocks workers.
  if (typeof window.Worker==='function') {
    try {
      if (location.protocol!=='file:' && document.currentScript?.src) {
        const entry=new URL(document.currentScript.src);
        worker=new Worker(new URL('./worker.js'+entry.search,entry));
      } else {
        const url=URL.createObjectURL(new Blob([ColonyFusion.workerSource()],{type:'text/javascript'}));
        try { worker=new Worker(url); } finally { URL.revokeObjectURL(url); }
      }
      worker.onerror=()=>{worker?.terminate();worker=null;};
    } catch { worker=null; }
  }
  function analyze(job) {
    if(!worker) return Promise.resolve(ColonyFusion.analyze(job));
    return new Promise((resolve, reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=()=>{
        worker.terminate(); worker=null;
        try { resolve(ColonyFusion.analyze(job)); }
        catch (error) { reject(error); }
      };
      worker.postMessage(job);
    });
  }
  // Cache compact detections only for the exact preset and slider values.
  // All secondary RGBA buffers are released after lossless encoding.
  async function prepare(photo,settings,key,primary=false){
    const start=performance.now();
    const input=photo.frame || await session.decode(photo.raw);
    const [view,raw]=await Promise.all([
      primary?null:analyze({frame:input,config:{...settings,compact:true}}),
      photo.raw||session.encode(input)
    ]);
    photo.raw=raw;
    photo.width=input.width;photo.height=input.height;
    if(view){
      photo.metrics=ColonyCapture.metrics(input,view.dish);
      if(photo.round>1 && !photo.metrics.whole)view.clipped=true;
      photo.view=view;photo.key=key;
      photo.dish=view.dish;photo.count=view.colonies.length;
      delete photo.frame;
    }
    photo.analysisMs=performance.now()-start;
  }

  async function requestAnalysis() {
    if(!frame || loading) return;
    revision++; queued=true;
    if(busy) return;
    busy=true;
    $('viewer').setAttribute('aria-busy','true');
    try {
      while(queued) {
        queued=false;
        const ticket=revision, input=frame, label=sourceName;
        const live=!!stream && label==='实时相机';
        const start=performance.now(),settings={...config,preview:live},key=JSON.stringify(settings);
        const batch=photos.map((p,i)=>({round:1,sequence:i+1,kind:'photo',...p}));
        const records=batch.length?batch:[{frame:input,round:1,sequence:1,kind:'demo'}];
        const compactViews=[];
        for(let i=1;i<batch.length && ticket===revision;i++){
          const p=batch[i];
          if(!p.view || p.key!==key){
            if(beforeLive)liveStatus('正在分析 '+i+' / '+batch.length);
            if(!worker && window.requestAnimationFrame)await new Promise(resolve=>window.requestAnimationFrame(resolve));
            if(ticket!==revision)break;
            await prepare(p,settings,key);
            // Drop the original live buffer too, without touching a published session.
            if(ticket===revision && photos[i].frame)photos[i]=p;
          }
          compactViews.push(p.view);
        }
        if(ticket!==revision)continue;
        if(beforeLive && compactViews.length)liveStatus('正在匹配 '+batch.length+' 帧红度…');
        const primary=records[0];
        if(!live && !primary.raw)await prepare(primary,settings,key,true);
        if(ticket!==revision)continue;
        const rounds=batch.some(p=>p.kind==='burst' || p.round>1)?batch.map(p=>p.round):undefined;
        const detectStart=performance.now();
        const result=await analyze({frame:input,config:settings,compactViews,rounds});
        if(ticket!==revision) continue;
        if(!live){
          primary.analysisMs=performance.now()-detectStart;
          primary.dish=result.dish;primary.count=result.colonies.length;
          primary.metrics=ColonyCapture.metrics(input,result.dish);
          records.forEach((p,i)=>p.registration=i?result.registrations[i-1]:
            {accepted:true,primary:true,count:result.colonies.length});
          if(beforeLive?.append){
            const added=batch.slice(beforeLive.photos.length);
            if(!added.some(p=>p.registration.accepted)){
              failedPhotos=failedPhotos.concat(added.map(p=>({...p,failed:true,settings})));
              cancelLive();
              notify('本轮未合并，已保留原结果。'+added[0].registration.reason+'。请确认同一皿完整入镜后再拍。');
              continue;
            }
            restoreReview(beforeLive);
          }else if(report?.photos[0].frame!==input || batch.length<publishedPhotos.length || batch[0]?.onlyPrimary)failedPhotos=[];
          delete primary.onlyPrimary;
          report={photos:records,settings,elapsedMs:performance.now()-start};
          photos=batch;
          $('shareState').textContent=shareHint;
        }
        const sameSource=displayed===input || !!beforeLive?.append || (live && previewing);
        if (!sameSource) {
          marks=[]; history=[]; view.focus(1);
          $('filter').value='all';
          $('significance').value='all';
          $('ranking').scrollTop=0;
        }
        const changed=displayed!==input || previewing;
        displayed=input;
        if(!live){publishedName=label;publishedPhotos=batch;}
        if(!live || !previewing)$('viewer').setAttribute('data-orientation',input.height>input.width?'portrait':'landscape');
        previewing=live;
        $('source').textContent=label;
        $('resolution').textContent=input.width+' × '+input.height;
        if(base.width!==input.width || base.height!==input.height){base.width=input.width;base.height=input.height;}
        if(live){
          previewResult=result;
          colonies=result.colonies;
          selected=null;
          $('count').textContent=result.count+' 个单菌落';
          $('estimate').textContent='预览约 '+result.count+' 颗';
          draw();
          continue;
        }
        const justCaptured=!!beforeLive;
        beforeLive=null;showPreview(false);
        $('retake').hidden=!batch[0]?.camera;
        registrations=result.registrations||[];
        updateBatch();
        if(justCaptured)$('another').focus?.();
        if($('notice').textContent==='正在精细分析…')notify();
        colonies=result.colonies;
        stats=result.stats;
        hiddenMarks=restoreMarks(colonies,marks);
        let closest=null;
        if(sameSource && selected && pinned) {
          let dist=Infinity;
          for(const c of colonies) {
            const d=Math.hypot(c.x-selected.x,c.y-selected.y);
            if(d<dist && d<Math.max(4,selected.radius)){closest=c;dist=d;}
          }
        }
        pinned=!!closest; selected=closest||colonies[0]||null;
        if(changed)baseCtx.putImageData(new ImageData(input.data,input.width,input.height),0,0);
        render(true);
      }
    } catch {
      if(beforeLive)cancelLive();
      else {photos=publishedPhotos;frame=displayed;sourceName=publishedName;}
      notify('图像分析或保存失败，未合并新画面。请重试或减少帧数。');
    }
    finally { busy=false; $('viewer').setAttribute('aria-busy','false'); }
  }

  const view=ColonyViewer.createView();
  const rect=()=>view.rect(plate.getBoundingClientRect(),base.width,base.height);
  let badgeBoxes=[];
  function draw() {
    if (!displayed) return;
    const box=plate.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const dpr=Math.min(previewing?1.5:3,window.devicePixelRatio||1);
    const width=Math.round(box.width*dpr),height=Math.round(box.height*dpr);
    if (plate.width!==width || plate.height!==height) {plate.width=width;plate.height=height;}
    const {left,top,scale,zoom}=rect();
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.setTransform(dpr*scale,0,0,dpr*scale,dpr*left,dpr*top);
    if(previewing){
      // Let the browser composite the video at camera speed. The transparent
      // overlay updates only after a completed detection, in two batched paths.
      video.style.left=left+'px';video.style.top=top+'px';
      video.style.width=base.width*scale+'px';video.style.height=base.height*scale+'px';
      badgeBoxes=[];
      if(showOverlay){
        const mode=$('density').value;
        if(mode!=='top'){
          ctx.beginPath();
          for(const c of colonies){
            ctx.moveTo(c.x+1.6/scale,c.y);
            ctx.arc(c.x,c.y,1.6/scale,0,Math.PI*2);
          }
          ctx.strokeStyle='#142031';ctx.lineWidth=2/scale;ctx.stroke();
          ctx.fillStyle='#76d9ff';ctx.fill?.();
        }
        // Keep provisional labels off the image while framing.
        if(mode!=='dots'){
          ctx.beginPath();
          for(const c of colonies.slice(0,5)){
            const r=Math.max(c.radius,5/scale);
            ctx.moveTo(c.x+r,c.y);ctx.arc(c.x,c.y,r,0,Math.PI*2);
          }
          ctx.strokeStyle='#183047';ctx.lineWidth=3/scale;ctx.stroke();
          ctx.strokeStyle='#ffac61';ctx.lineWidth=1.6/scale;ctx.stroke();
        }
      }
    }else{
      ctx.drawImage(base,0,0);
      badgeBoxes=showOverlay ? annotate(ctx,colonies,selected?.id,1/scale,$('density').value,base) : [];
    }
    ctx.restore();
    const units=Math.max(1,Math.min(50,Math.floor(56/scale)));
    $('scale').style.width=(scale*units)+'px';
    $('scaleText').textContent=units+' px';
    $('fit').textContent=+zoom.toFixed(1)+'×';
    $('minus').disabled=zoom<=1;
    $('plus').disabled=zoom>=8;
    plate.style.cursor=zoom>1?'grab':'crosshair';
  }
  function changeZoom(factor) {
    if (!displayed) return;
    const {zoom}=rect();
    view.focus(factor ? zoom*factor : 1,selected);
    draw();
  }
  $('minus').onclick=()=>changeZoom(0.5);
  $('plus').onclick=()=>changeZoom(2);
  $('fit').onclick=()=>changeZoom(0);
  $('focusSpot').onclick=()=>{
    if (!selected) return;
    view.focus(Math.max(4,rect().zoom),selected);
    draw();
    const stage=$('stage'),box=stage.getBoundingClientRect();
    if(box.top<0 || box.bottom>window.innerHeight)stage.scrollIntoView({block:'center'});
  };
  ColonyViewer.attach(plate,(from,to,ratio)=>{
    if (!displayed || previewing) return;
    view.gesture(plate.getBoundingClientRect(),base.width,base.height,from,to,ratio);
    draw();
  },p=>{
    if (!displayed || previewing) return;
    const r=rect(), {x,y}=r.point(p.x,p.y);
    if (x<0 || x>=base.width || y<0 || y>=base.height) return;
    select(findAt(x,y,colonies,badgeBoxes,11/r.scale),true);
  });

  function signalLine(c, detail=false) {
    if (c.significance==='insufficient') return detail ? '' : '<span class="signalLine">样本不足</span>';
    const z=c.z==null?'—':c.z.toFixed(2);
    const q=c.q==null?'—':c.q<0.001?'&lt;0.001':c.q.toFixed(3);
    const p=ColonyDistribution.pText(c.p).replace('<','&lt;');
    const label=detail ? '' : `<strong class="${c.significance}">${significanceText(c)}</strong>`;
    return `<span class="signalLine">${label}<span class="probability">${detail?'双侧 ':''}${p}</span><span>z ${z}</span><span>q ${q}</span></span>`;
  }

  const viewName=(p,i)=>(p.round>1?'第'+p.round+'轮':'')+
    (p.kind==='burst'||p.round>1?'帧'+p.sequence:'图'+(i+1));
  function renderFrameRanks(c){
    const panel=$('frameRanks');
    panel.hidden=!c?.viewRanks;
    if(panel.hidden){panel.innerHTML='';return;}
    const entries=publishedPhotos.map((photo,i)=>({photo,i}));
    entries.sort((a,b)=>a.photo.sequence-b.photo.sequence);
    const groups=c.roundStats||[{round:1}];
    panel.innerHTML='<strong>逐帧排名 · 融合 #'+c.rank+'</strong>'+groups.map(g=>{
      const summary=c.roundStats?'<p class="round">第 '+g.round+' 轮 · 匹配 '+g.matched+'/'+g.total+
        (g.matched?' · 中位数 '+g.median.toFixed(2)+' · 分差 '+g.spread.toFixed(2):'')+'</p>':'';
      const items=entries.filter(e=>e.photo.round===g.round);
      return summary+'<div class="frames-'+items.length+'">'+items.map(({photo,i})=>{
        const rank=c.viewRanks[i];
        const value=rank==null?(registrations[i-1]?.accepted?'未匹配':'已跳过'):'#'+rank;
        const label=photo.round>1?'帧'+photo.sequence:viewName(photo,i);
        return '<span>'+label+(i===0?' · 主图':'')+
          '<b class="'+(rank==null?'missing':'')+'">'+value+'</b>'+
          (rank==null?'':'<small>'+c.viewScores[i].toFixed(2)+'</small>')+'</span>';
      }).join('')+'</div>';
    }).join('');
  }

  function render(listChanged=false) {
    draw();
    if(previewing)return;
    $('count').textContent=colonies.length+' 个单菌落';
    $('csv').disabled=!colonies.length;
    const list=$('ranking');
    if (listChanged) {
      const summary=stats.n ? '中位数 '+stats.median.toFixed(2)+'　σ '+stats.sigma.toFixed(2) : '暂无统计';
      const small=stats.n<ColonyDetector.screening.minN;
      $('plateStats').textContent='整皿 '+stats.n+'　'+summary+(small?'　样本不足':'');
      $('redCount').textContent=small?'—':stats.red;
      $('whiteCount').textContent=small?'—':stats.white;
      $('listStats').textContent=summary;
      const note=$('contrastNote');
      const gap=stats.n>=20 ? colonies[9].score-colonies[19].score : Infinity;
      const low=!small && stats.sigma<=1;
      const crowded=gap<ColonyDetector.screening.minGap;
      note.hidden=!low && !crowded;
      note.textContent=note.hidden ? '' :
        (low?'整皿低对比度，多数菌落红度接近。':'')+
        (crowded?'第 10 与第 20 名仅差 '+gap.toFixed(2)+' 分，前十名可能换位。':'复拍时名次可能变化。')+
        '请在均匀光照下复核。';
      // In the two-column layout the inspector can be below the fold.
      $('rankWarning').hidden=note.hidden;
      $('rankWarning').textContent=note.hidden ? '' :
        (low?'整皿低对比度，':'')+(crowded?'前十名附近分差小，':'')+'复拍时名次可能变化。';
      const peak=Math.max(1,colonies[0]?.score||0);
      const focused=list.contains(document.activeElement)?document.activeElement.dataset.id:null;
      const filter=$('filter').value;
      const signal=$('significance').value;
      const shown=colonies.filter(c=>(filter==='all' || filter===(c.status||'pending')) &&
        (signal==='all' || signal===c.significance ||
          (signal==='significant' && ['red','white'].includes(c.significance))));
      list.innerHTML=shown.map(c=>`
        <button class="rankrow" data-id="${c.id}">
          <span class="rowMain">
          <span class="rowname">
            <span class="rank ${c.rank<=3?'top':''}">${String(c.rank).padStart(2,'0')}</span>
            <i class="swatch" style="background:${rgb(c)}"></i>
            <span class="cid">${formatId(c)}</span>
            ${c.views?'<span class="views">'+c.views+'/'+c.viewScores.length+'</span>':''}
          </span>
          <span class="status ${c.status||''}">${statusText(c)}</span>
          <span class="scorecell">
            <span class="track"><i style="width:${limit(100*c.score/peak,0,100)}%"></i></span>
            ${c.score.toFixed(1)}
          </span>
          </span>
          ${signalLine(c)}
        </button>`).join('') || '<p class="empty">'+(colonies.length?'没有符合筛选条件的菌落，可切回全部红度和全部状态。':'未检出单菌落，请切换场景或调整检测参数。')+'</p>';
      if (focused) list.querySelector('[data-id="'+focused+'"]')?.focus({preventScroll:true});
    }
    if(listChanged){
      for (const row of list.children) if(row.dataset.id)row.setAttribute('aria-pressed',String(Number(row.dataset.id)===selected?.id));
    }else{
      list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false');
      if(selected)list.querySelector('[data-id="'+selected.id+'"]')?.setAttribute('aria-pressed','true');
    }
    const picked=colonies.filter(c=>c.status==='picked').length;
    const excluded=colonies.filter(c=>c.status==='excluded').length;
    const pending=colonies.length-picked-excluded;
    $('progress').textContent=
      '待复核 '+pending+'　已挑取 '+picked+'　已排除 '+excluded+
      (hiddenMarks?'　另有 '+hiddenMarks+' 条未匹配，不导出':'');
    const c=selected;
    renderFrameRanks(c);
    $('pick').disabled=$('exclude').disabled=!c;
    $('undo').disabled=!history.length;
    $('next').disabled=!c || pending<=Number(!c?.status);
    $('focusSpot').disabled=!c;
    $('pick').querySelector('span').textContent=c?.status==='picked'?'取消挑取':'记录挑取';
    $('exclude').querySelector('span').textContent=c?.status==='excluded'?'撤回排除':'排除';
    $('detailRank').textContent=c?'排名 #'+c.rank:'暂无候选';
    $('identity').textContent=c?formatId(c):'';
    $('consistency').hidden=!c?.views;
    if(c?.views)$('consistency').textContent='匹配 '+c.views+'/'+c.viewScores.length+' 张 · '+
      (c.views===1?'仅主图':'分差 '+c.spread.toFixed(2))+' · 主图 '+c.viewScores[0].toFixed(2);
    $('state').textContent=c?statusText(c):'';
    $('state').className='status '+(c?.status||'');
    drawLoupe($('loupe').getContext('2d'),base,c);
    const {screening}=ColonyDetector;
    $('distribution').innerHTML=ColonyDistribution.chart(colonies,stats,c,screening);
    if (!c) {
      $('measurements').textContent='切换场景或调整参数后再试。';
      $('details').innerHTML='';
      $('sampleKey').textContent='';
      return;
    }
    const {kind,coreRadius,pixels}=c.sampling;
    const area=kind==='field' && !c.sampling.footprint?'检测圆':'等面积圆与轮廓';
    const core=kind==='pigment'?'全部有效前景':'核心半径上限 '+coreRadius.toFixed(2)+' px';
    $('sampleKey').innerHTML=`<span><i class="solidKey"></i>${area} · 半径 ${c.radius.toFixed(2)} px</span>
      <span><i class="dashKey"></i>计分 ${pixels.length} 像素 · ${core}</span>`;
    const cautions=[c.edge && '靠近皿边',c.glare && '可能反光',
      c.backgroundWeight<1 && '背景采样不稳定'].filter(Boolean);
    $('measurements').innerHTML=`<div>红度 <b>${c.score.toFixed(2)}</b>　圆度 ${c.circularity.toFixed(2)}　${c.area} px²</div>
      <div>RGB (${c.rgb.join(', ')})</div><div>中心 (${Math.round(c.x)}, ${Math.round(c.y)}) px</div>
      ${cautions.length?'<div>'+cautions.join(' · ')+'，请复核</div>':''}`;
    const summary=ColonyDistribution.takeaway(c,colonies,stats,screening);
    $('details').innerHTML=`<strong class="${c.significance}">${summary}</strong>${signalLine(c,true)}`;
  }
  function select(c,fromImage=false) {
    if (!c || previewing) return;
    selected=c; pinned=true;
    if (!fromImage && rect().zoom>1) view.focus(rect().zoom,c);
    render();
    const list=$('ranking'),row=list.querySelector('[data-id="'+c.id+'"]');
    if (row) list.scrollTop+=row.getBoundingClientRect().top-list.getBoundingClientRect().top-(list.clientHeight-row.clientHeight)/2;
  }
  $('ranking').addEventListener('click',e=>{
    select(colonies.find(c=>c.id===Number(e.target.closest('button')?.dataset.id)));
    const target=selected?.viewRanks?$('frameRanks'):$('inspect');
    const box=target.getBoundingClientRect();
    if (box.top<0 || box.bottom>window.innerHeight) target.scrollIntoView({block:'center'});
  });
  $('significance').onchange=$('filter').onchange=()=>{ $('ranking').scrollTop=0; render(true); };
  function mark(status) {
    if (!selected || stream || previewing) return;
    const {x,y,radius}=selected;
    history.push({marks,point:{x,y,radius}});
    if (history.length>100) history.shift();
    marks=marks.filter(m=>!matchesMark(m,selected));
    if (selected.status!==status) marks.push({x:selected.x,y:selected.y,radius:selected.radius,status});
    pinned=true;
    hiddenMarks=restoreMarks(colonies,marks);
    // Only a status filter can change list membership during review.
    if($('filter').value!=='all'){render(true);return;}
    const badge=$('ranking').querySelector('[data-id="'+selected.id+'"] .status');
    if(badge){
      badge.className='status '+(selected.status||'');
      badge.textContent=statusText(selected);
    }
    render();
  }
  $('pick').onclick=()=>mark('picked');
  $('exclude').onclick=()=>mark('excluded');
  $('undo').onclick=()=>{
    if (!history.length || stream) return;
    const prev=history.pop();
    marks=prev.marks;
    hiddenMarks=restoreMarks(colonies,marks);
    render(true);
    select(colonies.find(c=>matchesMark(prev.point,c)));
  };
  $('next').onclick=()=>{
    if (!selected) return;
    const next=colonies.find(c=>!c.status && c.rank>selected.rank) || colonies.find(c=>!c.status);
    select(next);
  };
  function overlay(on) {
    showOverlay=on;
    $('overlay').setAttribute('aria-pressed',on);
    draw();
  }
  $('overlay').onclick=()=>overlay(!showOverlay);
  $('density').onchange=()=>overlay(true);
  function scene(name) {
    Object.assign(config,ColonyDetector.presets[name]);
    $('scene').value=name;
    ranges.forEach(fn=>fn());
    requestAnalysis();
  }
  $('scene').onchange=()=>scene($('scene').value);
  $('reset').onclick=()=>scene('auto');
  function expand(on){
    $('viewer').classList.toggle('enlarged',on);document.body.style.overflow=on?'hidden':'';
    $('expand').setAttribute('aria-label',on?'收起视图':'放大视图');$('expand').title=on?'收起视图':'放大视图';
    draw();
  }
  $('expand').onclick=()=>expand(!$('viewer').classList.contains('enlarged'));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(stream || streamRequest || beforeLive)cancelLive();else expand(false);}});
  if(typeof ResizeObserver!=='undefined') new ResizeObserver(draw).observe(plate);
  else window.addEventListener('resize',draw);
  $('help').onclick=()=>$('guide').showModal(); $('closeHelp').onclick=()=>$('guide').close();

  function pixels(source,w,h,live=false){
    function sample({width,height}) {
      if(capture.width!==width || capture.height!==height){capture.width=width;capture.height=height;}
      captureCtx.imageSmoothingQuality=live?'low':'high';
      captureCtx.clearRect(0,0,width,height);
      captureCtx.drawImage(source,0,0,width,height);
      return captureCtx.getImageData(0,0,width,height);
    }
    const size=live?ColonyDetector.previewSize(w,h):ColonyDetector.analysisSize(w,h,false);
    const preview=sample(size);
    if (live || (size.width===w && size.height===h)) return preview;
    const detail=ColonyDetector.analysisSize(w,h,false,preview);
    // Resample the original, keeping one coordinate system for marks and CSV.
    return detail.width===size.width && detail.height===size.height ? preview : sample(detail);
  }
  function stopCamera(){
    clearTimeout(timer);burst.reset();previewResult=null;beforeLive=null;
    if(stream) stream.getTracks().forEach(track=>track.stop());
    stream=null; video.srcObject=null;streamRequest=false;
    $('camera').querySelector('span').textContent='开启相机';
  }
  function switchSource(){
    // Keep the visible snapshot usable if a replacement image or camera fails.
    if(beforeLive)cancelLive();
    if (stream || streamRequest) {
      stopCamera();
      if(!previewing)showPreview(false);
    }
    generation++;
    loading=false;photos=publishedPhotos;
    revision++;
    queued = false;
    if (displayed) {
      frame = displayed;
      sourceName = previewing?'相机定格':publishedName;
    }
    pinned = false;
    notify();
    return generation;
  }
  function mayReplace() {
    return !marks.length || window.confirm('换图会清空挑取记录。继续换图吗？如需保存，请取消并导出 CSV。');
  }
  function presentDemo(){
    if (!mayReplace()) return;
    switchSource();photos=[];sourceName='合成演示平板';frame=ColonyDemo.makeDemo();requestAnalysis();
  }
  $('demo').onclick=presentDemo;
  function updateBatch(){
    $('batch').hidden=!publishedPhotos.length;
    $('addView').hidden=publishedPhotos.length>=maxViews || publishedPhotos.some(p=>p.round>1) || !!failedPhotos.length;
    $('another').disabled=remaining()<3;
    $('anotherLabel').textContent=remaining()<3?'已达连拍上限':'再拍一轮';
    $('single').hidden=!registrations.length && !failedPhotos.length;
    const summary=registrations.map((r,i)=>viewName(publishedPhotos[i+1],i+1)+' '+(r.accepted?
      '旋转 '+(r.angle>180?r.angle-360:r.angle).toFixed(1)+'° · 匹配 '+r.count+' 颗':
      r.reason+'，已跳过'));
    for(const p of failedPhotos)summary.push('第'+p.round+'轮帧'+p.sequence+' '+p.registration.reason+'，未合并');
    const groups=session.summarize(sessionPhotos());
    const rounds=groups.map(g=>'第 '+g.round+' 轮 '+g.accepted+'/'+g.frames+' 帧'+(g.accepted?'':'（未合并）'));
    const counts=groups.length+' 轮 · 共 '+sessionPhotos().length+' 帧　'+rounds.join('　');
    const title=registrations.length?'同皿融合 '+(1+registrations.filter(r=>r.accepted).length)+'/'+publishedPhotos.length+' 张':
      failedPhotos.length?'已保留主图':'以当前照片为主图，可再添加 1–'+(maxViews-1)+' 张';
    $('fusionStatus').textContent=(registrations.length || failedPhotos.length?counts+'\n':'')+
      title+'　'+summary.join('　');
    $('fusionStatus').scrollTop=0;
    $('fusionStatus').title=rounds.join('\n');
  }
  function analyzeBatch(batch){
    photos=batch;frame=batch[0].frame;sourceName=batch[0].name;
    loading=false;notify('正在精细分析…');return requestAnalysis();
  }
  async function loadFiles(files,append=false,native=false){
    if(!files.length)return;
    if(append && (failedPhotos.length || publishedPhotos.some(p=>p.round>1)))return;
    const batch=append?publishedPhotos.slice():[];
    if(files.length+batch.length>maxViews){notify('同皿融合最多 '+maxViews+' 张，请重新选择。');return;}
    if(!append && !mayReplace())return;
    const token=switchSource();
    loading=true;
    // Decode sequentially and retain only the working images for reanalysis.
    for(const file of files){
      notify('正在读取照片 '+(batch.length+1)+'…');
      const url=URL.createObjectURL(file), image=new Image();
      try{
        image.src=url;await image.decode(); if(token!==generation)return;
        batch.push({frame:pixels(image,image.naturalWidth,image.naturalHeight),name:file.name,kind:native?"camera":"photo",camera:native});
      }catch{
        if(token===generation){
          loading=false;notify('无法读取这张图片，请选择可解码的 JPG、PNG 或 WebP 图片。');
          if(previewing)requestAnalysis();
        }
        return;
      }finally{URL.revokeObjectURL(url);}
    }
    return analyzeBatch(batch);
  }
  $('takePhoto').onclick=()=>{
    if(stream || streamRequest) freeze();
    $('photo').click();
  };
  $('upload').onclick=()=>$('file').click();
  $('fusion').onclick=()=>$('multi').click();
  $('addView').onclick=()=>$('extra').click();
  $('single').onclick=()=>{switchSource();analyzeBatch([{...publishedPhotos[0],sequence:1,round:1,onlyPrimary:true}]);};
  for (const input of [$('file'),$('photo'),$('multi'),$('extra')]) {
    input.onchange=({target})=>{
      const files=Array.from(target.files);
      target.value='';
      return loadFiles(files,input===$('extra'),input===$('photo'));
    };
  }
  let dragDepth=0;
  const fileDrag=e=>!$('plateWorkspace').hidden && Array.from(e.dataTransfer?.types||[]).includes('Files');
  window.addEventListener('dragenter',e=>{if(fileDrag(e)){e.preventDefault();dragDepth++;$('viewer').classList.add('drag');}});
  window.addEventListener('dragover',e=>{if(fileDrag(e))e.preventDefault();});
  window.addEventListener('dragleave',()=>{if(--dragDepth<=0){dragDepth=0;$('viewer').classList.remove('drag');}});
  window.addEventListener('drop',e=>{if(!fileDrag(e))return;e.preventDefault();dragDepth=0;$('viewer').classList.remove('drag');loadFiles(Array.from(e.dataTransfer.files));});

  function showPreview(on){
    document.body.setAttribute('data-preview',String(on));
    if(on){
      liveStatus(automatic?'请将整皿对准镜头':'手动模式');
      for(const option of $('frameCount').options||[])option.disabled=!!beforeLive?.append && +option.value>remaining();
      $('estimate').textContent='实时取景';
      $('freezeLive').disabled=false;
      $('autoLive').disabled=false;
      $('frameCount').disabled=!automatic;
      $('cancelLive').focus?.();
    }
    video.hidden=!on;
    $('csv').disabled=on || !colonies.length;
    $('png').disabled=on;
    $('share').disabled=on || !report || sharing;
    $('density').disabled=on;
    $('batch').hidden=on || !publishedPhotos.length;
  }
  function restoreReview(prior){
    marks=prior.marks;history=prior.history;
    $('filter').value=prior.filter;$('significance').value=prior.signal;
    selected=prior.selected;pinned=!!selected;
  }
  $('epTab').addEventListener('click',()=>{if(stream || streamRequest || beforeLive)cancelLive();});
  function cancelLive(){
    const prior=beforeLive;
    generation++;revision++;queued=false;stopCamera();
    if(!prior){showPreview(false);return;}
    previewing=false;
    frame=displayed=prior.frame;photos=publishedPhotos=prior.photos;
    sourceName=publishedName=prior.name;
    restoreReview(prior);
    colonies=prior.colonies;
    showPreview(false);notify();
    if(frame){
      base.width=frame.width;base.height=frame.height;
      baseCtx.putImageData(new ImageData(frame.data,frame.width,frame.height),0,0);
      $('viewer').setAttribute('data-orientation',frame.height>frame.width?'portrait':'landscape');
      $('source').textContent=publishedName;
      $('resolution').textContent=frame.width+' × '+frame.height;
      updateBatch();render(true);
    }
    $('camera').focus?.();
  }
  function freeze(message='',batch=null){
    if(beforeLive?.append && (!batch && (message || !stream || video.readyState<2 || !video.videoWidth))){
      cancelLive();notify('本轮已取消，原结果已保留。');return;
    }
    let still=batch?.[0].frame;
    // Capture synchronously while the track still owns its decoded frame.
    // Both sizing passes read from the video, never the downsampled overlay.
    if(!batch && stream && video.readyState>=2 && video.videoWidth){
      try{still=pixels(video,video.videoWidth,video.videoHeight);}catch{}
    }
    const prior=beforeLive;
    if(prior?.append && !still){cancelLive();notify('未读到原帧，原结果已保留。');return;}
    generation++;revision++;queued=false;stopCamera();
    video.hidden=true;
    if(still || previewing){
      frame=still||displayed;sourceName=batch?'自动定格':'相机定格';
      const captured=(batch||[{frame,name:sourceName,sequence:1}]).map(p=>({...p,
        round:prior?.round||1,kind:batch?'burst':'camera',camera:true}));
      photos=prior?.append?prior.photos.concat(captured):captured;
      if(prior?.append){frame=prior.frame;sourceName=prior.name;}
      if(prior){
        beforeLive=prior;
        $('liveState').textContent=batch?'正在匹配 '+batch.length+' 帧红度…':'正在精细分析…';
        $('freezeLive').disabled=true;
        $('autoLive').disabled=true;
        $('frameCount').disabled=true;
      }
      // Hold the captured image on screen while waiting for the worker.
      if(still && previewing){
        const {left,top,scale}=rect();
        const box=plate.getBoundingClientRect();
        ctx.save();
        ctx.setTransform(plate.width/box.width,0,0,plate.height/box.height,left*plate.width/box.width,top*plate.height/box.height);
        ctx.clearRect(-left,-top,box.width,box.height);
        if(batch){
          capture.width=still.width;capture.height=still.height;
          captureCtx.putImageData(still,0,0);
        }
        ctx.drawImage(capture,0,0,base.width*scale,base.height*scale);
        ctx.restore();
      }
      $('source').textContent=sourceName;
      notify(message || (still?'正在精细分析…':'无法读取原帧，已使用最后一帧预览图。'));
      return requestAnalysis();
    }
    showPreview(false);
    frame=displayed;sourceName=publishedName;photos=publishedPhotos;
    notify(message);
  }
  async function camera(append=false){
    if(stream||streamRequest)return freeze();
    if(append){
      if(!publishedPhotos.length || remaining()<3)return;
      if(busy || loading){notify('正在分析，请稍后再拍。');return;}
      automatic=true;
      $('autoLive').setAttribute('aria-pressed','true');
      $('autoLive').textContent='自动定格开';
      if(+$('frameCount').value>remaining())$('frameCount').value=remaining()>=5?'5':'3';
      burst=ColonyCapture.create(+$('frameCount').value);
    }else if (!mayReplace()) return;
    const token=switchSource();
    if(window.isSecureContext===false || !navigator.mediaDevices?.getUserMedia){
      notify('此页面无法开启实时相机。请点“拍照识别”拍一张照片继续。如需实时预览，请通过 HTTPS 或在电脑本机通过 localhost 打开。');
      return;
    }
    streamRequest=true;$('camera').querySelector('span').textContent='取消开启';
    try{
      const acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920}}});
      if(token!==generation){acquired.getTracks().forEach(t=>t.stop());return;}
      stream=acquired;video.srcObject=stream;
      const ended=()=>{if(token===generation)freeze('相机采集已结束，已保留最近的画面。');};
      for(const track of stream.getVideoTracks()) track.addEventListener('ended',ended,{once:true});
      await video.play();if(token!==generation)return;
      beforeLive={append,round:append?roundNumber():1,colonies,frame:displayed,name:publishedName,photos:publishedPhotos,marks,history,selected,
        filter:$('filter').value,signal:$('significance').value};
      photos=[];showPreview(true);
      ctx.clearRect(0,0,plate.width,plate.height);
      video.style.width='100%';video.style.height='100%';
      video.style.left='0';video.style.top='0';
      streamRequest=false;$('camera').querySelector('span').textContent='定格并关闭';
      let stamp=-1;
      async function tick(){
        if(token!==generation) return;
        const started = performance.now();
        if(!busy && video.readyState>=2 && video.videoWidth){
          if(video.currentTime!=null && video.currentTime===stamp){
            timer=setTimeout(()=>tick().catch(ended),83);
            return;
          }
          stamp=video.currentTime;
          sourceName='实时相机';frame=pixels(video,video.videoWidth,video.videoHeight,true);
          // Both reads are synchronous, before the worker can introduce lag.
          const still=automatic && burst.ready(started) ?
            pixels(video,video.videoWidth,video.videoHeight) : null;
          previewResult=null;
          await requestAnalysis();
          if(token!==generation)return;
          if(automatic && previewResult){
            const next=burst.advance(ColonyCapture.quality(frame,previewResult),started,still);
            liveStatus(next.message);
            if(next.batch)return freeze('',next.batch);
          }
        }
        if(token===generation) timer=setTimeout(()=>tick().catch(ended),Math.max(8,83-(performance.now()-started)));
      }
      await tick();
    }catch(error){
      if(token===generation){
        const blocked=error.name==='NotAllowedError' || error.name==='SecurityError';
        freeze(blocked?'浏览器限制了实时相机访问。请点“拍照识别”继续，或在浏览器设置中允许相机访问。':'实时相机暂时不可用。请点“拍照识别”继续，或用“选择图片”打开已有照片。');
      }
    }
  }
  $('camera').onclick=$('retake').onclick=()=>camera();
  $('another').onclick=()=>camera(true);
  $('cancelLive').onclick=cancelLive;
  $('freezeLive').onclick=()=>freeze();
  $('autoLive').onclick=()=>{
    automatic=!automatic;burst.reset();
    $('frameCount').disabled=!automatic;
    $('autoLive').setAttribute('aria-pressed',String(automatic));
    $('autoLive').textContent=automatic?'自动定格开':'自动定格关';
    liveStatus(automatic?'请将整皿对准镜头':'手动模式');
  };
  window.addEventListener('pagehide',()=>{if(stream||streamRequest)freeze();});

  function save(blob,extension) {
    const url=URL.createObjectURL(blob), a=document.createElement('a');
    a.download='菌落筛选-'+new Date().toISOString().replace(/[:.]/g,'-')+'.'+extension;
    a.href=url;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function fullCSV(){
    const rounds=(colonies[0]?.roundStats || failedPhotos.length)?sessionPhotos():null;
    return csvText(colonies,base.width,base.height,stats,publishedPhotos.map(viewName),rounds);
  }
  $('share').onclick=async()=>{
    if(sharing || !report || beforeLive || previewing)return;
    sharing=true;$('share').disabled=true;
    const status=$('shareState');
    status.textContent='请在分享菜单选择微信。';
    const current=report;
    try{
      const blob=session.bundle({...report,photos:sessionPhotos(),colonies,stats,csv:fullCSV(),
        device:session.environment(navigator,window),version:$('assetVersion').content,
        screening:ColonyDetector.screening});
      const result=await session.share(blob,navigator,save);
      if(report===current)status.textContent={
        shared:'已交给系统分享。',cancelled:'已取消分享，数据仍保留在本页。',
        download:'已请求下载 ZIP。请在下载列表中找到文件，通过微信文件传输助手发到电脑。若微信拦截下载，请用系统浏览器打开。'
      }[result];
    }catch{status.textContent='数据包生成失败，请释放存储空间或更换浏览器后重试。';}
    finally{sharing=false;$('share').disabled=!!beforeLive;}
  };
  $('csv').onclick=()=>{
    if(previewing || !colonies.length)return;
    const text = fullCSV();
    save(new Blob([text], {type: 'text/csv;charset=utf-8'}), 'csv');
  };
  $('png').onclick=()=>{
    if(previewing || !displayed)return;
    const out=document.createElement('canvas');out.width=base.width;out.height=base.height;
    const target=out.getContext('2d');
    target.drawImage(base,0,0);
    annotate(target,colonies,selected?.id,1,$('density').value);
    out.toBlob(blob=>{if(blob)save(blob,'png');else notify('浏览器未能生成 PNG，请重试。');},'image/png');
  };
  presentDemo();
})();
