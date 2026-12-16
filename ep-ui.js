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
  const batchState=()=>({points:{},frame:null,selected:null,views:[],index:0,overlay:true,missingOnly:false,badgeSeq:false,...ep.fuse([],{peer:true})});
  let single=singleState(),batch=batchState(),many=false,reference='',busy=false;
  let stream=null,timer,epoch=0,starting=false;
  const active=()=>many?batch:single;
  const activePoints=()=>many?(batch.views[batch.index]?.points||batch.points):single.points;
  const rows=()=>many?batch.rows:single.queue.rows;
  const current=()=>many?batch.views[batch.index]:single.result;
  const reading=()=>single.result?.pellets[0];
  const visible=()=>!$('epWorkspace').hidden;
  let labels=[];

  function controls(){
    const pending=single.queue.pending.length,pts=activePoints(),cal=current()?.calibration?.patches;
    for(const id of ['epSingle','epBatch','epOpen','epShoot','epCamera','epClear','epUndo','epFinish',
      'epView','epRemove','epWhite','epBlack','epRed','epReset','epShare','epCsv','epMissingOnly','epRefSingle','epBadgeMode','epOrderMode','epLineMode'])$(id).disabled=busy;
    $('epConfirm').disabled=busy || !reading() || !!reference;
    $('epId').disabled=$('epTarget').disabled=busy || !!pending;
    $('epFinish').disabled=busy || !pending;
    $('epUndo').disabled=busy || !(pending || single.queue.rows.length);
    $('epShare').disabled=$('epCsv').disabled=busy || !rows().length;
    $('epWhite').disabled=$('epBlack').disabled=$('epRed').disabled=busy || !active().frame;
    $('epClear').disabled=busy || !(active().frame || rows().length || (!many && pending) || Object.keys(pts).length);
    $('epViews').hidden=!many || !batch.views.length;
    $('epRefScope').hidden=!many || batch.views.length<2;
    $('epSettings').hidden=$('epLive').hidden=$('epCamera').hidden=many;
    $('epBatchInfo').hidden=!many;
    $('epFile').multiple=many;
    press('epSingle',!many);press('epBatch',many);press('epOverlay',batch.overlay);press('epBadgeMode',batch.badgeSeq);
    set('epBadgeMode',batch.badgeSeq?'标：顺位':'标：排名');
    set('epCameraLabel',starting?'取消开启':stream?'关闭相机':'开启相机');
    set('epOpenLabel',many && batch.views.length?'添加角度':'选择图片');
    set('epProgress','已采集 '+pending+' / '+$('epTarget').value+' 次');
    set('epPending',single.queue.pending.map((p,i)=>'第'+(i+1)+'次 '+score(p.score)).join('　'));
    for(const key in names)press('ep'+key[0].toUpperCase()+key.slice(1),key===reference);
    set('epRefState',Object.keys(pts).map(k=>names[k]).join(' · ')||'未启用');
    const picked=cal?['white','black','red'].filter(k=>cal[k]).map(k=>names[k]+' RGB('+cal[k].rgb.map(Math.round).join(',')+')✓').join(' · '):'';
    set('epRefValues',(picked?'已采样：'+picked+' ｜ ':'')+'合格标准：黑最亮 ≤ 120（推荐哑光黑胶带），白比黑三通道差 ≥ 65（推荐纯白无字纸），红校正红度 ≥ 12 且红蓝差 ≥ 10（推荐纯正红胶带/红卡）');
    set('epRefHint',reference?'请在图上点选'+names[reference]+'色区域，再按同一按钮可取消。':
      many?($('epRefSingle').checked?'当前仅调整本图参考色，不影响其他角度。':'默认按几何对齐自动同步各图参考色；若某张色卡移出画面可切到该图单独微调。'):'位置沿用至下次取图，仅对后续采集生效。');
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
    const list=view?.pellets||[];
    const unmatched=new Set(many?(batch.registrations[batch.index]?.unmatchedRanks||[]):[]);
    for(const p of list){
      if(many && !batch.overlay)break;
      const row=many?batch.rows.find(r=>r.viewRanks[batch.index]===p.rank):null;
      const focus=many && row?.id===selected;
      const miss=many && unmatched.has(p.rank);
      const badgeRank=row?row.rank:p.rank,badgeText=many?(batch.badgeSeq?(row?row.seq:'未'):badgeRank):'';
      const color=focus?'#fff':!many?'#71ffda':miss?'#ff8b6a':badgeRank<=3?'#ffb659':'#70d7ff';
      ctx.beginPath();ctx.ellipse(p.x,p.y,p.a,p.b,p.angle,0,2*Math.PI);
      ctx.strokeStyle='#102438';ctx.lineWidth=3*unit;ctx.stroke();
      if(miss)ctx.setLineDash([4*unit,3*unit]);
      ctx.strokeStyle=color;ctx.lineWidth=1.5*unit;ctx.stroke();
      if(miss)ctx.setLineDash([]);
      if(!many)continue;
      const label=placeLabel(p,list,w,h,10*unit),{x,y,r}=label;
      labels.push({...label,rowId:row?.id||null,pelletRank:p.rank});
      ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);
      ctx.fillStyle=focus?'#fff':'#102438';ctx.fill();
      ctx.fillStyle=focus?'#102438':color;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='bold '+(Number(badgeText)>=100?10:13)*unit+'px sans-serif';
      ctx.fillText(badgeText,x,y);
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
    const list=rows(),state=active(),total=many?batch.views.length:0;
    const ordered=many && list.length?ep.spatialOrder(list,$('epOrderMode').value||'row'):[];
    const missingList=total>1?list.filter(p=>p.views<total):[];
    if(!missingList.length)batch.missingOnly=false;
    const shown=(many && batch.missingOnly)?missingList:list;
    const chosen=shown.find(p=>p.id===state.selected)||shown[0]||list[0];
    state.selected=chosen?.id;
    set('epCount',list.length+' 管');
    $('epMissingBar').hidden=!(many && total>1);
    if(many && total>1){
      set('epMissingSummary',missingList.length?
        '全匹配 '+(list.length-missingList.length)+' 管 · 缺图 '+missingList.length+' 管':
        '全部 '+list.length+' 管均完整匹配');
      $('epMissingOnly').disabled=!missingList.length;
      $('epMissingOnly').textContent=missingList.length?'仅看缺图 ('+missingList.length+')':'仅看缺图';
      press('epMissingOnly',batch.missingOnly);
    }
    const table=$('epRows'),detail=$('epDetail');
    table.textContent='';detail.textContent='';
    function line(parent,tag,text){
      const item=document.createElement(tag);
      item.textContent=text;parent.append(item);return item;
    }
    detail.hidden=!chosen;
    if(!chosen)line(table,'p',many?'载入照片后，点选沉淀核对各图红度。':'保存第一管后，排名会按红度从高到低更新。');
    else{
      line(detail,'strong',chosen.id+' · 第 '+chosen.rank+' 名 · 中位数 '+score(chosen.score));
      const gridPos=ordered.find(o=>o.id===chosen.id);
      if(gridPos)line(detail,'p','摆放顺位：第 '+gridPos.seq+' 管（第 '+gridPos.gridRow+' 行第 '+gridPos.gridCol+' 列）');
      if(many && total>1 && chosen.views<total){
        const missed=chosen.viewScores.map((v,i)=>v==null?'图 '+(i+1)+(batch.registrations[i]?.accepted?'（未匹配）':'（整图跳过）'):null).filter(Boolean);
        line(detail,'p','缺失 '+(total-chosen.views)+' 张：'+missed.join('、')).className='epWarn';
      }
      const parts=chosen.viewScores.map((v,i)=>{
        const info=many?chosen.viewWarnings[i]:chosen.readings[i].warnings;
        const value=v==null?(batch.registrations[i]?.accepted?'未匹配':'已跳过'):
          score(v)+(many?'（图内第 '+chosen.viewRanks[i]+' 名）':'');
        return (many?'图 '+(i+1):'第 '+(i+1)+' 次')+' '+value+(info?.length?' · '+info.join('、'):'');
      });
      for(const part of parts)line(detail,'p',part);
    }
    for(const p of shown){
      const button=line(table,'button','');
      button.className='epLine';button.setAttribute('aria-pressed',p===chosen);
      if(many && total>1 && p.views<total)button.dataset.missing='true';
      for(const text of [p.rank,p.id,score(p.score),p.views>1?score(p.spread):'—',p.views+'/'+(p.target??p.viewScores.length)])
        line(button,'span',text);
      button.onclick=()=>{state.selected=p.id;ranking();draw();button.focus?.({preventScroll:true});};
    }
    if(many){
      $('epView').textContent='';
      const status=batch.views.map((view,i)=>{
        const r=batch.registrations[i];
        const miss=r?.accepted && r.total>r.count?'（未匹配 '+(r.total-r.count)+' 管）':'';
        const cal=view.calWarning?'（'+view.calWarning+'）':'';
        const label=total===1?'图 1 · '+view.pellets.length+' 管'+cal:
          '图 '+(i+1)+' · '+(r?.accepted?'检出 '+r.total+' / 匹配 '+r.count+' 管'+miss:'跳过 · '+r?.reason)+cal;
        const option=line($('epView'),'option',label);option.value=String(i);
        return label;
      });
      $('epView').value=String(batch.index);
      set('epAlignment',status.join('　')||'上传多张同排照片，全部平等融合、互为补充。');
      set('epLegend','全部照片平等融合（无主图限制）。圆圈数字为'+(batch.badgeSeq?'摆放顺位':'综合排名')+'，前三标橙色，选中标白色，虚线珊瑚圈为未匹配点。');
    }
    controls();
    renderChart(ordered,chosen?.id);
  }
  function renderChart(ordered,chosenId){
    const box=$('epChartBox');
    if(!many || !ordered?.length){box.hidden=true;$('epChartPlot').innerHTML='';$('epChartKey').innerHTML='';return;}
    box.hidden=false;
    const pts=activePoints(),lineMode=$('epLineMode').value||'both',st=ep.chartStats(ordered);
    set('epChartTitle','按摆放顺位红度柱状图（'+ordered.length+' 管）');
    set('epChartCal',pts.red?'色卡已校准（红卡=100）':(pts.white||pts.black)?'黑白参考已校准':'未启用色卡校准');
    const left=36,right=64,top=18,bottom=28,minSlot=ordered.length>30?16:22;
    const vw=Math.max(560,ordered.length*minSlot+left+right),vh=196;
    const pw=vw-left-right,ph=vh-top-bottom,yMax=Math.max(10,(st.max||0)*1.12);
    const yOf=v=>(top+ph*(1-Math.max(0,v)/yMax)).toFixed(1);
    const slot=pw/ordered.length,barW=Math.max(6,Math.min(26,slot*.72));
    const grid=[0,yMax/2,yMax].map(v=>`<line class="epChartGrid" x1="${left}" x2="${left+pw}" y1="${yOf(v)}" y2="${yOf(v)}"/><text class="epChartLabel" x="${left-4}" y="${Number(yOf(v))+4}" text-anchor="end">${v.toFixed(0)}</text>`).join('');
    const bars=ordered.map((p,i)=>{
      const x=(left+(i+.5)*slot-barW/2).toFixed(1),y=yOf(p.score),h=Math.max(1,top+ph-Number(y)).toFixed(1);
      return `<rect class="epBar" data-id="${p.id}" data-top="${p.rank<=3}" data-selected="${p.id===chosenId}" x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${h}"><title>顺位 ${p.seq}（第${p.gridRow}行第${p.gridCol}列）· 红度 ${score(p.score)} · 总排名 #${p.rank}</title></rect>`;
    }).join('');
    const xTicks=ordered.map((p,i)=>{
      const x=(left+(i+.5)*slot).toFixed(1);
      return `<text class="epChartLabel epChartSeq" x="${x}" y="${vh-7}" text-anchor="middle">${p.seq}</text>`;
    }).join('');
    const ym=Number(yOf(st.median)),ymean=Number(yOf(st.mean));
    const close=lineMode==='both' && Math.abs(ym-ymean)<12;
    const ymText=(close && ym<=ymean)?ym-5:(close?ym+10:ym+4);
    const ymeanText=(close && ymean<ym)?ymean-5:(close?ymean+10:ymean+4);
    const medLine=lineMode==='mean'?'':`<line class="epChartMedian" x1="${left}" x2="${left+pw}" y1="${ym.toFixed(1)}" y2="${ym.toFixed(1)}"/><text class="epChartMedianText" x="${left+pw+4}" y="${ymText.toFixed(1)}">中位 ${score(st.median)}</text>`;
    const meanLine=lineMode==='median'?'':`<line class="epChartMean" x1="${left}" x2="${left+pw}" y1="${ymean.toFixed(1)}" y2="${ymean.toFixed(1)}"/><text class="epChartMeanText" x="${left+pw+4}" y="${ymeanText.toFixed(1)}">均值 ${score(st.mean)}</text>`;
    $('epChartPlot').innerHTML=`<svg viewBox="0 0 ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="按摆放顺位绘制的红度柱状图，中位数 ${score(st.median)}，平均数 ${score(st.mean)}">${grid}${bars}<line class="epChartAxis" x1="${left}" x2="${left+pw}" y1="${top+ph}" y2="${top+ph}"/>${medLine}${meanLine}${xTicks}</svg>`;
    const cur=ordered.find(o=>o.id===chosenId);
    $('epChartKey').innerHTML=(cur?`<span class="epKeyItem">当前选中<b>顺位 #${cur.seq}（${cur.gridRow}行${cur.gridCol}列）· 红度 ${score(cur.score)}</b></span>`:'')+
      `<span><span class="epKeyItem">中位数<b>${score(st.median)}</b></span>　<span class="epKeyItem">平均数<b>${score(st.mean)}</b></span>　<span class="epKeyItem">最高<b>${score(st.max)}</b></span>　<span class="epKeyItem">最低<b>${score(st.min)}</b></span></span>`;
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
  $('epRefSingle').onchange=controls;
  $('epMissingOnly').onclick=()=>{batch.missingOnly=!batch.missingOnly;ranking();};
  $('epBadgeMode').onclick=()=>{batch.badgeSeq=!batch.badgeSeq;controls();draw();ranking();};
  $('epOrderMode').onchange=()=>{
    if(many && batch.views.length){batch.selected=null;commitBatch(batch.views,batch.index,batch.frame);}
    else ranking();
  };
  $('epLineMode').onchange=ranking;
  $('epChartPlot').onclick=event=>{
    const id=event.target?.dataset?.id||event.target?.getAttribute?.('data-id');
    if(!id)return;
    batch.selected=id;ranking();draw();
  };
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
    batch={...batch,views,index,points,frame,...ep.fuse(views,{peer:true,orderMode:$('epOrderMode').value||'row'})};
    const warns=views.map((v,i)=>v.calWarning?'图'+(i+1)+'（'+v.calWarning+'）':null).filter(Boolean);
    if(views.length && !batch.rows.length)notice('未检出沉淀，请检查光照或参考色校准区域。');
    else if(warns.length)notice(warns.join('；'));
    render();
  }
  function patchDriftWarning(refCal,cal){
    if(!refCal || !cal)return '';
    if(Math.max(...cal.black)-Math.max(...refCal.black)>30)return '黑卡偏灰或压边，建议复核';
    if(refCal.patches.red && cal.patches.red && Math.abs(cal.scale-refCal.scale)>refCal.scale*.35)return '红卡偏差较大，建议复核';
    return '';
  }
  async function importFiles(input){
    const files=Array.from(input.files);input.value='';
    if(!files.length || !visible())return;
    stop();reference='';
    return run(async()=>{
      const views=batch.views.slice(),template=views[0]?.points||batch.points;
      const hasCal=many && Object.keys(template).length>0;
      const refFrame=hasCal && views.length?(batch.index===0 && batch.frame?batch.frame:await session.decode(views[0].raw)):null;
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
          const raw=ep.detect(frame,{});
          let view={...raw,basePellets:raw.pellets,points:{}};
          if(hasCal && refFrame && views.length){
            const pts=ep.syncPatches(refFrame,{pellets:views[0].basePellets||views[0].pellets,calibration:views[0].calibration},template,frame,raw);
            try{
              const cal=ep.detect(frame,pts);
              const baseReg=ColonyFusion.register({colonies:views[0].basePellets||views[0].pellets},{colonies:raw.pellets});
              const calReg=ColonyFusion.register({colonies:views[0].pellets},{colonies:cal.pellets});
              if(baseReg.accepted && !calReg.accepted)view={...view,calWarning:'色卡校准后配准失败，已保留原检出'};
              else{
                const drift=patchDriftWarning(views[0].calibration,cal.calibration);
                view={...cal,basePellets:raw.pellets,points:pts,...(drift?{calWarning:drift}:{})};
              }
            }catch{
              view={...view,calWarning:'未自动找到色卡，已保留原图检出'};
            }
          }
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
    batch.selected=null;commitBatch(views,0,frame,views[0]?.points||{});
  });

  function calibrate(points){
    return run(async()=>{
      if(many){
        const srcIdx=batch.index,srcView=batch.views[srcIdx],hasPts=Object.keys(points).length>0;
        const srcBase=srcView.basePellets||(Object.keys(srcView.points||{}).length?ep.detect(batch.frame,{}).pellets:srcView.pellets);
        const srcDet=ep.detect(batch.frame,points);
        const updatedSrc={...srcDet,basePellets:srcBase,points,raw:srcView.raw};
        if($('epRefSingle').checked && hasPts){
          const views=batch.views.map((v,i)=>i===srcIdx?updatedSrc:v);
          commitBatch(views,srcIdx,batch.frame,views[0]?.points||points);
          return;
        }
        const order=batch.views.map((_,i)=>i).filter(i=>i!==srcIdx);
        const views=new Array(batch.views.length);
        views[srcIdx]=updatedSrc;
        for(const i of order){
          const v=batch.views[i],frame=await session.decode(v.raw);
          const baseDet=v.basePellets?{...ep.detect(frame,{}),pellets:v.basePellets}:Object.keys(v.points||{}).length?ep.detect(frame,{}):v;
          const basePellets=baseDet.pellets;
          if(!hasPts){
            views[i]={...(Object.keys(v.points||{}).length?ep.detect(frame,{}):v),basePellets,points:{},raw:v.raw};
            continue;
          }
          const pts=ep.syncPatches(batch.frame,{pellets:srcBase,calibration:srcDet.calibration},points,frame,{pellets:basePellets});
          try{
            const cal=ep.detect(frame,pts);
            const p0Base=i===0?basePellets:(views[0].basePellets||views[0].pellets);
            const p0Cal=i===0?cal.pellets:views[0].pellets;
            const baseOk=i===0 || ColonyFusion.register({colonies:p0Base},{colonies:basePellets}).accepted;
            const calOk=i===0 || ColonyFusion.register({colonies:p0Cal},{colonies:cal.pellets}).accepted;
            if(baseOk && !calOk)views[i]={...ep.detect(frame,{}),basePellets,points:{},raw:v.raw,calWarning:'校准后配准失败，请切到此图重选'};
            else{
              const drift=patchDriftWarning(srcDet.calibration,cal.calibration);
              views[i]={...cal,basePellets,points:pts,raw:v.raw,...(drift?{calWarning:drift}:{})};
            }
          }catch{
            views[i]={...ep.detect(frame,{}),basePellets,points:{},raw:v.raw,calWarning:'未自动找到色卡，请切到此图重选'};
          }
        }
        commitBatch(views,srcIdx,batch.frame,points);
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
      const points={...activePoints(),[reference]:{x,y}};
      reference='';return calibrate(points);
    }
    if(!many)return;
    const {width,height,pellets}=current();
    const dist=p=>Math.hypot(x*width-p.x,y*height-p.y);
    const label=labels.find(q=>dist(q)<=q.r);
    const hit=label?pellets.find(p=>p.rank===label.pelletRank):pellets.slice().sort((a,b)=>dist(a)-dist(b))[0];
    if(!hit || (!label && dist(hit)>Math.max(hit.a*2,Math.min(width,height)*.04)))return;
    const selected=label?.rowId?batch.rows.find(r=>r.id===label.rowId):batch.rows.find(p=>p.viewRanks[batch.index]===hit.rank);
    if(!selected){notice('本图第 '+hit.rank+' 名（红度 '+score(hit.score)+'）未匹配到其余图片，可能该管位置偏离较大。');return;}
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
