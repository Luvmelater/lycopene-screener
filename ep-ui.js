(() => {
  'use strict';
  const $=id=>document.getElementById(id),ep=EPTubes,session=ColonySession;
  const canvas=$('epCanvas'),ctx=canvas.getContext('2d'),video=$('epVideo');
  const scratch=document.createElement('canvas'),decoder=scratch.getContext('2d',{willReadFrequently:true});
  const names={white:'白',black:'黑',red:'红'};
  const score=v=>Number.isFinite(v)?v.toFixed(2):'—';
  const set=(id,value)=>{$(id).textContent=value;};
  const press=(id,value)=>$(id).setAttribute('aria-pressed',value);
  const notice=text=>{set('epStatus',text);$('epStatus').hidden=!text;};
  const singleState=()=>({points:{},frame:null,result:null,selected:null,queue:ep.queue()});
  const batchState=()=>({points:{},frame:null,selected:null,views:[],index:0,overlay:true,...ep.fuse([])});
  let single=singleState(),batch=batchState(),many=false,reference='',busy=false;
  let stream=null,timer,epoch=0,starting=false;
  const active=()=>many?batch:single;
  const rows=()=>many?batch.rows:single.queue.rows;
  const current=()=>many?batch.views[batch.index]:single.result;
  const reading=()=>single.result?.pellets[0];
  const visible=()=>!$('epWorkspace').hidden;
  let labels=[];

  function controls(){
    const pending=single.queue.pending.length;
    for(const id of ['epSingle','epBatch','epOpen','epShoot','epCamera','epClear','epUndo','epFinish',
      'epView','epRemove','epWhite','epBlack','epRed','epReset','epShare','epCsv'])$(id).disabled=busy;
    $('epConfirm').disabled=busy || !reading() || !!reference;
    $('epId').disabled=$('epTarget').disabled=busy || !!pending;
    $('epFinish').disabled=busy || !pending;
    $('epUndo').disabled=busy || !(pending || single.queue.rows.length);
    $('epShare').disabled=$('epCsv').disabled=busy || !rows().length;
    $('epWhite').disabled=$('epBlack').disabled=$('epRed').disabled=busy || !active().frame;
    $('epClear').disabled=busy || !(active().frame || rows().length || (!many && pending) || Object.keys(active().points).length);
    $('epViews').hidden=!many || !batch.views.length;
    $('epSettings').hidden=$('epLive').hidden=$('epCamera').hidden=many;
    $('epBatchInfo').hidden=!many;
    $('epFile').multiple=many;
    press('epSingle',!many);press('epBatch',many);press('epOverlay',batch.overlay);
    set('epCameraLabel',starting?'取消开启':stream?'关闭相机':'开启相机');
    set('epOpenLabel',many && batch.views.length?'添加角度':'选择图片');
    set('epProgress','已采集 '+pending+' / '+$('epTarget').value+' 次');
    set('epPending',single.queue.pending.map((p,i)=>'第'+(i+1)+'次 '+score(p.score)).join('　'));
    for(const key in names)press('ep'+key[0].toUpperCase()+key.slice(1),key===reference);
    set('epRefState',Object.keys(active().points).map(k=>names[k]).join(' · ')||'未启用');
    set('epRefHint',reference?'请在图上点选'+names[reference]+'色区域，再按同一按钮可取消。':
      many?'固定参考色位置。选点会重新分析所有图片，请切换各图核对。':'位置沿用至下次取图，仅对后续采集生效。');
  }

  // Prefer the top of each tip. Shift to a free side near edges and in
  // dense groups. The same hit boxes are used for touch selection.
  function placeLabel(p,list,w,h,r){
    for(const angle of [-90,90,-45,45,-135,135,0,180]){
      const a=angle*Math.PI/180,d=p.a+r+1;
      const x=p.x+Math.cos(a)*d,y=p.y+Math.sin(a)*d;
      if(x<r || x>w-r || y<r || y>h-r)continue;
      if(labels.some(q=>Math.hypot(x-q.x,y-q.y)<2*r+1))continue;
      if(list.some(q=>q!==p && Math.hypot(x-q.x,y-q.y)<r+q.a+1))continue;
      return {x,y,r,rank:p.rank};
    }
    return {x:p.x,y:p.y,r,rank:p.rank};
  }
  function draw(){
    labels=[];
    const {frame,selected}=active(),view=current();
    canvas.hidden=!frame;
    $('epAim').hidden=!!frame || many;
    $('epPrompt').hidden=!!frame;
    if(!frame){
      set('epPrompt',many?'拍摄整组管，或选择同一排列的多张照片':'将一支管的沉淀对准圆心');
      return;
    }
    const {width:w,height:h}=frame,side=Math.min(w,h);
    // Keep small JPEGs sharp, with enough backing pixels for legible labels.
    const scale=Math.max(1,Math.min(3,1300/Math.max(w,h)));
    if(canvas.width!==Math.round(w*scale) || canvas.height!==Math.round(h*scale)){
      canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
    }
    ctx.setTransform(1,0,0,1,0,0);
    ctx.drawImage(scratch,0,0,canvas.width,canvas.height);
    ctx.setTransform(scale,0,0,scale,0,0);
    const unit=Math.max(1,Math.max(w,h)/540);
    ctx.lineWidth=1.6*unit;
    if(!many){
      ctx.strokeStyle='#82ffed';ctx.setLineDash([5*unit,4*unit]);
      ctx.beginPath();ctx.arc(w/2,h/2,.12*side,0,2*Math.PI);ctx.stroke();ctx.setLineDash([]);
    }
    const primary=many && batch.index===0;
    const list=primary?batch.rows:view?.pellets||[];
    const selectedRank=primary?null:batch.rows.find(p=>p.id===selected)?.viewRanks[batch.index];
    for(const p of list){
      if(many && !batch.overlay)break;
      const focus=many && (primary?p.id===selected:p.rank===selectedRank);
      const color=focus?'#fff':!many?'#71ffda':p.rank<=3?'#ffb659':'#70d7ff';
      ctx.beginPath();ctx.ellipse(p.x,p.y,p.a,p.b,p.angle,0,2*Math.PI);
      ctx.strokeStyle='#102438';ctx.lineWidth=3*unit;ctx.stroke();
      ctx.strokeStyle=color;ctx.lineWidth=1.5*unit;ctx.stroke();
      if(!many)continue;
      const label=placeLabel(p,list,w,h,10*unit),{x,y,r}=label;
      labels.push(label);
      ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);
      ctx.fillStyle=focus?'#fff':'#102438';ctx.fill();
      ctx.fillStyle=focus?'#102438':color;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='bold '+(p.rank>=100?10:13)*unit+'px sans-serif';
      ctx.fillText(p.rank,x,y);
    }
    for(const [key,{x,y,radius}] of Object.entries(view?.calibration.patches||{})){
      ctx.lineWidth=2*unit;ctx.strokeStyle='#ffec70';
      ctx.strokeRect(x-radius,y-radius,radius*2,radius*2);
      ctx.font='bold '+14*unit+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillStyle='#102438';ctx.fillRect(x-9*unit,y+radius,18*unit,18*unit);
      ctx.fillStyle='#ffec70';ctx.fillText(names[key],x,y+radius+9*unit);
    }
  }

  function preview(){
    const p=reading();
    set('epScore',score(p?.score));
    $('epQuality').setAttribute('data-warn',!!p?.warnings.length || !!single.frame && !p);
    set('epQuality',p?[...p.warnings,'有效像素 '+p.pixels,'已剔除高光 '+Math.round(p.glare*100)+'%'].join(' · '):
      single.frame?'未找到可测沉淀，请居中并检查反光和曝光。':'每换一个角度确认一次，达到次数后自动换管。');
    $('epConfirm').disabled=busy || !p || !!reference;
    draw();
  }
  function showFrame(frame){
    active().frame=frame;
    if(frame){
      scratch.width=frame.width;scratch.height=frame.height;
      decoder.putImageData(new ImageData(frame.data,frame.width,frame.height),0,0);
    }
    if(!many)preview();else draw();
  }

  function ranking(){
    const list=rows(),state=active();
    const chosen=list.find(p=>p.id===state.selected)||list[0];
    state.selected=chosen?.id;
    set('epCount',list.length+' 管');
    const table=$('epRows'),detail=$('epDetail');
    table.textContent='';detail.textContent='';
    function line(parent,tag,text){
      const item=document.createElement(tag);
      item.textContent=text;parent.append(item);return item;
    }
    detail.hidden=!chosen;
    if(!chosen)line(table,'p',many?'载入主图后，点选沉淀核对各图排名。':'保存第一管后，排名会按红度从高到低更新。');
    else{
      line(detail,'strong',chosen.id+' · 第 '+chosen.rank+' 名 · 中位数 '+score(chosen.score));
      const parts=chosen.viewScores.map((v,i)=>{
        const info=many?chosen.viewWarnings[i]:chosen.readings[i].warnings;
        const value=v==null?(batch.registrations[i-1]?.accepted?'未匹配':'已跳过'):
          score(v)+(many?'（第 '+chosen.viewRanks[i]+' 名）':'');
        return (many?'图 '+(i+1):'第 '+(i+1)+' 次')+' '+value+(info?.length?' · '+info.join('、'):'');
      });
      for(const part of parts)line(detail,'p',part);
    }
    for(const p of list){
      const button=line(table,'button','');
      button.className='epLine';button.setAttribute('aria-pressed',p===chosen);
      for(const text of [p.rank,p.id,score(p.score),p.views>1?score(p.spread):'—',p.views+'/'+(p.target??p.viewScores.length)])
        line(button,'span',text);
      button.onclick=()=>{state.selected=p.id;ranking();draw();table.children[p.rank-1]?.focus?.({preventScroll:true});};
    }
    if(many){
      $('epView').textContent='';
      const status=batch.views.map((view,i)=>{
        const r=batch.registrations[i-1];
        const label=i===0?'主图 · '+view.pellets.length+' 管':'图 '+(i+1)+' · '+(r.accepted?'匹配 '+r.count+' 管':'跳过 · '+r.reason);
        const option=line($('epView'),'option',label);option.value=String(i);
        return label;
      });
      $('epView').value=String(batch.index);
      set('epAlignment',status.join('　')||'首张确定编号，后续照片按位置配准。');
      set('epLegend',(batch.index?'副图数字为本图排名':'主图数字为最终排名')+'。前三名标橙色，选中项改标白色。点排名可核对各图。');
    }
    controls();
  }
  function render(){
    ranking();showFrame(active().frame);
    set('epShareState',many?'包含所有角度的工作图、诊断 JSON 和 CSV。':'仅导出已保存的管，含各次工作图、诊断 JSON 和 CSV。');
  }
  function stop(){
    epoch++;clearTimeout(timer);starting=false;
    stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;
    controls();
  }
  function switchMode(batchMode){
    if(busy)return;
    if(stream || starting)stop();
    reference='';many=batchMode;notice('');render();
  }
  $('epTab').onclick=()=>{
    $('plateWorkspace').hidden=true;$('epWorkspace').hidden=false;
    press('plateTab',false);press('epTab',true);render();
  };
  $('plateTab').onclick=()=>{
    if(!visible())return;
    stop();$('plateWorkspace').hidden=false;$('epWorkspace').hidden=true;
    press('plateTab',true);press('epTab',false);
  };
  $('epBatch').onclick=()=>switchMode(true);
  $('epSingle').onclick=()=>switchMode(false);
  $('epTarget').oninput=controls;
  $('epOverlay').onclick=()=>{batch.overlay=!batch.overlay;press('epOverlay',batch.overlay);draw();};
  window.addEventListener('pagehide',stop);

  async function run(task){
    if(busy)return;
    busy=true;controls();notice('');
    try{await task();}
    catch(error){notice(error.message||'无法读取图像，请重试。');}
    finally{busy=false;controls();}
  }
  function pixels(source,width,height){
    const scale=Math.min(1,(many?1600:800)/Math.max(width,height));
    if(scratch.width!==Math.round(width*scale))scratch.width=Math.round(width*scale);
    if(scratch.height!==Math.round(height*scale))scratch.height=Math.round(height*scale);
    decoder.clearRect(0,0,scratch.width,scratch.height);
    decoder.drawImage(source,0,0,scratch.width,scratch.height);
    return decoder.getImageData(0,0,scratch.width,scratch.height);
  }
  function read(frame){
    single.frame=frame;single.result=null;
    try{single.result=ep.detect(frame,single.points,true);}
    finally{preview();}
  }
  $('epCamera').onclick=async()=>{
    if(starting || stream){stop();return;}
    if(!navigator.mediaDevices?.getUserMedia || window.isSecureContext===false){
      notice('实时相机需要 HTTPS 或本机权限，请用拍照或选择图片。');return;
    }
    const token=++epoch;
    starting=true;single.frame=null;single.result=null;preview();controls();notice('');
    try{
      const source=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
      if(token!==epoch){source.getTracks().forEach(t=>t.stop());return;}
      stream=source;video.srcObject=source;
      const ended=()=>{if(token===epoch){stop();notice('相机已中断，请重新开启或选择图片。');}};
      for(const track of source.getTracks())track.addEventListener?.('ended',ended,{once:true});
      await video.play();if(token!==epoch)return;
      starting=false;controls();
      let stamp=-1;
      function tick(){
        if(token!==epoch)return;
        if(!busy && video.videoWidth && video.currentTime!==stamp){
          stamp=video.currentTime;
          try{
            const first=!single.frame;
            read(pixels(video,video.videoWidth,video.videoHeight));
            if(first)controls();
          }
          catch(error){stop();notice(error.message);return;}
        }
        timer=setTimeout(tick,110);
      }
      tick();
    }catch{if(token===epoch){stop();notice('相机不可用，请检查权限或选择图片。');}}
  };

  function commitBatch(views,index,frame,points=batch.points){
    batch={...batch,views,index,points,frame,...ep.fuse(views)};
    if(views.length && !views[0].pellets.length)notice('主图未检出沉淀，请检查光照、校准区域或更换主图。');
    render();
  }
  async function importFiles(input){
    const files=Array.from(input.files);input.value='';
    if(!files.length || !visible())return;
    stop();reference='';
    return run(async()=>{
      const views=batch.views.slice();
      let first;
      try{
        for(const [index,file] of files.entries()){
          if(many)notice('正在分析第 '+(index+1)+' / '+files.length+' 张…');
          const url=URL.createObjectURL(file),img=new Image();
          let frame;
          try{
            img.src=url;await img.decode();
            frame=pixels(img,img.naturalWidth,img.naturalHeight);
          }finally{URL.revokeObjectURL(url);}
          if(!many){read(frame);return;}
          if(!first)first=frame;
          const view=ep.detect(frame,batch.points);
          views.push({...view,raw:await session.encode(frame)});
        }
        notice('');
        commitBatch(views,batch.views.length,first);
      }catch(error){
        showFrame(active().frame);
        throw Error('未能导入，请检查照片或校准位置。'+error.message);
      }
    });
  }
  $('epFile').onchange=()=>importFiles($('epFile'));
  $('epPhoto').onchange=()=>importFiles($('epPhoto'));
  $('epOpen').onclick=()=>{stop();$('epFile').click();};
  $('epShoot').onclick=()=>{stop();$('epPhoto').click();};
  $('epView').onchange=()=>run(async()=>{
    const i=Number($('epView').value),frame=await session.decode(batch.views[i].raw);
    batch.index=i;batch.frame=frame;render();
  });
  $('epRemove').onclick=()=>run(async()=>{
    const views=batch.views.filter((_,i)=>i!==batch.index);
    const frame=views.length?await session.decode(views[0].raw):null;
    batch.selected=null;commitBatch(views,0,frame);
  });

  function calibrate(points){
    return run(async()=>{
      if(many){
        const views=[];
        for(const [i,view] of batch.views.entries()){
          const frame=i===batch.index?batch.frame:await session.decode(view.raw);
          views.push({...ep.detect(frame,points),raw:view.raw});
        }
        commitBatch(views,batch.index,batch.frame,points);
      }else{
        const result=single.frame?ep.detect(single.frame,points,true):null;
        single.points=points;single.result=result;preview();
      }
    });
  }
  for(const key in names){
    $('ep'+key[0].toUpperCase()+key.slice(1)).onclick=()=>{
      reference=reference===key?'':key;controls();
    };
  }
  $('epReset').onclick=()=>{reference='';return calibrate({});};
  canvas.onclick=event=>{
    if(busy || !active().frame)return;
    const box=canvas.getBoundingClientRect();
    const x=(event.clientX-box.left)/box.width,y=(event.clientY-box.top)/box.height;
    if(reference){
      const points={...active().points,[reference]:{x,y}};
      reference='';return calibrate(points);
    }
    if(!many)return;
    const {width,height,pellets}=current();
    const dist=p=>Math.hypot(x*width-p.x,y*height-p.y);
    const label=labels.find(q=>dist(q)<=q.r);
    const list=batch.index?pellets:batch.rows;
    const hit=label?list.find(p=>p.rank===label.rank):list.slice().sort((a,b)=>dist(a)-dist(b))[0];
    if(!hit || (!label && dist(hit)>Math.max(hit.a*2,Math.min(width,height)*.04)))return;
    const selected=batch.index?batch.rows.find(p=>p.viewRanks[batch.index]===hit.rank):hit;
    if(!selected){notice('此位置未匹配主图。');return;}
    batch.selected=selected.id;ranking();draw();
    $('epRows').children[selected.rank-1]?.scrollIntoView?.({block:'nearest'});
  };

  function saved(tube){
    if(tube){
      $('epId').value=single.queue.next();single.selected=tube.id;
      notice('已保存 '+tube.id+' · 中位数 '+score(tube.score)+' · 请换管');
    }
    single.frame=null;single.result=null;
    render();
  }
  $('epConfirm').onclick=()=>run(async()=>{
    const p=reading(),frame=single.frame;
    if(!p || reference)return;
    const id=$('epId').value.trim(),target=Number($('epTarget').value);
    const raw=await session.encode(frame);
    saved(single.queue.confirm(id,target,{...p,width:frame.width,height:frame.height,
      calibration:single.result.calibration,raw}));
  });
  $('epFinish').onclick=()=>{if(!busy)saved(single.queue.finish());};
  $('epUndo').onclick=()=>{
    const last=single.queue.undo();
    if(!last)return;
    $('epId').value=last.id;$('epTarget').value=String(last.target);
    notice('已撤销 '+last.id+' 的末次采集，请重新测量。');render();
  };
  $('epClear').onclick=()=>{
    if(!window.confirm('清空当前模式的图片和读数？请确认已导出。'))return;
    stop();reference='';notice('');
    if(many)batch=batchState();
    else{single=singleState();$('epId').value=single.queue.next();}
    render();
  };
  function save(blob,ext){
    const a=document.createElement('a'),url=URL.createObjectURL(blob);
    a.href=url;a.download='LycoScope-EP-'+(many?'batch-':'single-')+Date.now()+'.'+ext;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  $('epCsv').onclick=()=>save(new Blob([ep.csv(rows())],{type:'text/csv;charset=utf-8'}),'csv');
  $('epShare').onclick=()=>run(async()=>{
    const blob=ep.bundle({rows:rows(),views:many?batch.views:undefined,
      registrations:many?batch.registrations:undefined,version:$('assetVersion').content});
    const result=await session.share(blob,navigator,save);
    set('epShareState',{download:'已请求下载 ZIP，可从下载目录转发到微信。',shared:'已交给系统分享。',cancelled:'已取消，记录仍保留在本页。'}[result]);
  });
})();
