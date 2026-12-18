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
  const batchState=()=>({points:{},frame:null,selected:null,views:[],index:0,overlay:true,missingOnly:false,badgeSeq:false,pruneMode:false,review:false,layoutBlocked:false,seqMap:{},groupSeqMap:{},groupLabels:{},nameLabels:{},...ep.fuse([],{peer:true})});
  const applyPruned=(pellets,pruned)=>{
    if(!pruned?.length)return pellets;
    const kept=pellets.filter(p=>!pruned.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<=q.r));
    return kept;
  };
  // Bound decoded-image memory to three working frames; point corrections use
  // observations and never need this decoder cache at all.
  const frameCache=new Map();
  function cacheFrame(raw,frame){
    frameCache.delete(raw);frameCache.set(raw,frame);
    while(frameCache.size>3)frameCache.delete(frameCache.keys().next().value);
    return frame;
  }
  async function frameOf(view){return frameCache.get(view.raw)||cacheFrame(view.raw,await session.decode(view.raw));}
  let hover=null;
  const repStoreKey='lycoscope.ep.replicates.v1',expectedStoreKey='lycoscope.ep.expected.v1';
  const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const loadRepStorage=()=>{
    try{
      const saved=JSON.parse(globalThis.localStorage?.getItem(repStoreKey)||'null');
      if(saved && Array.isArray(saved.list))return {list:saved.list,controlSeq:saved.controlSeq,controlName:saved.controlName||null,matchMode:saved.matchMode==='name'?'name':'layout',selectedSeq:null,labels:saved.labels||{},nextNum:saved.nextNum||saved.list.length+1};
    }catch{}
    return {list:[],controlSeq:undefined,controlName:null,matchMode:'layout',selectedSeq:null,labels:{},nextNum:1};
  };
  let single=singleState(),batch=batchState(),rep=loadRepStorage(),many=false,reference='',busy=false;
  try{
    const savedExpected=globalThis.localStorage?.getItem(expectedStoreKey);
    if(savedExpected && Number.isSafeInteger(Number(savedExpected)) && Number(savedExpected)>=1)$('epExpected').value=String(Number(savedExpected));
  }catch{}
  const readExpected=()=>{
    const n=Number($('epExpected')?.value);
    return Number.isSafeInteger(n) && n>=1?n:0;
  };
  let committedExpected=readExpected(),expectedTimer;
  const expectedCount=()=>committedExpected;
  function saveRepStorage(){
    try{globalThis.localStorage?.setItem(repStoreKey,JSON.stringify({list:rep.list,controlSeq:rep.controlSeq,controlName:rep.controlName||null,matchMode:rep.matchMode||'layout',labels:rep.labels,nextNum:rep.nextNum}));}catch{}
  }
  let stream=null,timer,epoch=0,starting=false;
  const active=()=>many?batch:single;
  const activePoints=()=>many?(batch.views[batch.index]?.points||batch.points):single.points;
  const rows=()=>many?batch.rows:single.queue.rows;
  const current=()=>many?batch.views[batch.index]:single.result;
  const reading=()=>single.result?.pellets[0];
  const visible=()=>!$('epWorkspace').hidden;
  let groupMode='',groupSummary=null,groupState={controlSeq:null,selectedSeq:null},savedMethod,savedMetric;
  const batchMatch=()=>groupMode?'layout':(rep.matchMode==='name'?'name':'layout');
  const statsState=()=>groupMode?groupState:rep;
  const tubeLabels=()=>groupMode?batch.groupLabels:(batchMatch()==='name'?batch.nameLabels:rep.labels);
  const canEdit=(owner=batch,view=current())=>many && visible() && !busy && batch===owner && !!view && current()===view;
  const correctionHelp='将鼠标移到圆圈查看目标，或轻触选管。开启「删误检点 / 恢复」后点实线圈删除，再点已删圈恢复。可在纠偏列表强制保留或撤回。';
  function clearHover(){
    hover=null;
    $('epHoverHint').hidden=!many;
    set('epHoverHint',many?correctionHelp:'');
  }
  function validOutput(){
    if(!many)return !!rows().length;
    if(!batch.layoutOK || !batch.rows.length || expectedTimer!=null)return false;
    try{ep.checkSeq(batch.rows);if(!groupMode)ep.checkReplicates(rep.list);return true;}
    catch(error){notice(error.message);return false;}
  }
  function selectControl(seq,name){
    const state=statsState();
    state.controlSeq=seq;
    if(groupMode==='name')state.controlName=groupSummary?.rows.find(p=>p.seq===seq)?.name;
    else if(!groupMode && batchMatch()==='name')state.controlName=seq==null?null:(name||repSummary().rows.find(p=>p.seq===seq)?.name||null);
    if(!groupMode)saveRepStorage();
    renderReplicates();
  }
  function resetGroupSelection(){groupState={controlSeq:null,selectedSeq:null};}
  const labelOf=seq=>{
    const v=typeof tubeLabels()?.[seq]==='string'?tubeLabels()[seq].trim():'';
    return v||'';
  };
  const displayTube=p=>{
    const name=many?labelOf(p.seq):'';
    return name?name+' ('+p.id+')':p.id;
  };
  const currentSeqs=()=>{
    if(groupMode || (batchMatch()==='name' && batch.rows.length))return batch.rows.map(p=>p.seq).sort((a,b)=>a-b);
    const setIds=new Set();
    for(const item of rep.list[0]?.items||[])setIds.add(item.seq);
    if(!setIds.size)for(const r of rep.list)for(const item of r.items||[])setIds.add(item.seq);
    for(const r of batch.rows||[])if(Number.isFinite(r.seq))setIds.add(r.seq);
    if(!setIds.size && expectedCount()>0)for(let i=1;i<=expectedCount();i++)setIds.add(i);
    return Array.from(setIds).sort((a,b)=>a-b);
  };
  let labels=[];

  function rackWarnings(){
    if(!batch.rows.length)return '';
    const warnings=[];
    if(batch.fallback)warnings.push('阵列未形成多数或存在错列歧义，已用通用融合，请核对预设和管位');
    const lost=batch.lostSupport;
    if(lost)warnings.push('剔除 '+lost+' 个高支持度点，请撤销自动剔除复核');
    for(const [key,name,mode] of [['gridRow','行','row'],['gridCol','列','col']]){
      const counts=[];
      for(const p of batch.rows)if(p[key])counts[p[key]-1]=(counts[p[key]-1]||0)+1;
      if(counts.length<2)continue;
      const typical=counts.slice().sort((a,b)=>a-b)[Math.floor(counts.length/2)];
      const uneven=Array.from(counts,(n,i)=>n!==typical && (i<counts.length-1 || n>typical || groupMode===mode)?
        '第 '+(i+1)+' '+name+' '+(n||0)+' 管':'').filter(Boolean);
      if(uneven.length)warnings.push(name+'管数不均（'+uneven.join('、')+'），请复核分组');
    }
    const noisy=batch.rows.filter(p=>p.outlierFrames?.length);
    if(noisy.length)warnings.push('跨帧跳变 '+noisy.map(p=>p.id).join('、'));
    return warnings.length?' ⚠ '+warnings.join('；'):'';
  }
  function controls(){
    const pending=single.queue.pending.length,pts=activePoints(),cal=current()?.calibration?.patches;
    for(const id of ['epSingle','epBatch','epOpen','epShoot','epCamera','epClear','epUndo','epFinish',
      'epView','epRemove','epAutoRef','epWhite','epBlack','epRed','epReset','epShare','epCsv','epMissingOnly','epRefSingle','epBadgeMode','epPruneMode','epRestorePruned','epOrderMode','epChartSort','epLineMode','epChartBatchName',
      'epGroupMode','epGroupSize','epMatchMode','epUseNameMatch','epDropOldReps','epSaveRep','epRepMetric','epRepControl','epRepMethod','epRepAdjust','epRepErr','epRepSort','epRepCsv','epRepClear','epRepBatchName','epBatchNameClose','epBatchNameStart','epBatchNameDelim','epBatchNameFill','epBatchNameReset','epTubeName','epTubeOrder','epTubeNameApply','epTubeOrderApply'])$(id).disabled=busy;
    $('epBatchNameApply').disabled=busy || !$('epBatchNameInput').value.trim();
    $('epGrouping').hidden=!many;
    $('epGroupSizeBox').hidden=groupMode!=='block';
    $('epMatchModeBox').hidden=!!groupMode;
    $('epMatchMode').disabled=busy || !!groupMode;
    $('epMatchMode').value=batchMatch();
    $('epRepMethod').disabled=$('epRepMetric').disabled=busy || !!groupMode;
    $('epRepClear').hidden=$('epRepRename').hidden=!!groupMode;
    if(!groupMode && batchMatch()==='layout' && rep.list[0]?.layout){
      $('epOrderMode').disabled=true;
      $('epOrderMode').value=rep.list[0].orderMode;
    }
    const showBlock=many && !groupMode && !!rep.list.length && !!batch.views.length && !!batch.layoutBlocked;
    $('epLayoutBlock').hidden=!showBlock;
    if(showBlock){
      const first=rep.list[0];
      set('epLayoutBlockText','重复区已存「'+first.name+'（'+first.items.length+' 管）」位置模板，当前批（'+(batch.beforeAlignment||batch.baseFusion?.rows?.length||0)+' 管）管数或摆法不同，已暂停按原坐标对齐。');
    }
    $('epSaveRep').hidden=!!groupMode || !many || !batch.rows.length;
    $('epSaveRep').disabled=busy || !validOutput();
    set('epSaveRepLabel','保存为第 '+rep.nextNum+' 次重复');
    $('epRepCsv').disabled=$('epRepClear').disabled=busy || !rep.list.length;
    if(groupMode)$('epRepCsv').disabled=busy || !groupSummary?.rows.length;
    $('epConfirm').disabled=busy || !reading() || !!reference;
    $('epId').disabled=$('epTarget').disabled=busy || !!pending;
    $('epFinish').disabled=busy || !pending;
    $('epUndo').disabled=busy || !(pending || single.queue.rows.length);
    $('epShare').disabled=$('epCsv').disabled=busy || !validOutput();
    $('epAutoRef').disabled=$('epWhite').disabled=$('epBlack').disabled=$('epRed').disabled=busy || !active().frame;
    $('epClear').disabled=busy || !(active().frame || rows().length || (!many && pending) || Object.keys(pts).length);
    $('epViews').hidden=!many || !batch.views.length;
    $('epRestorePruned').hidden=!many || !(current()?.pruned?.length>0);
    $('epRefScope').hidden=!many || batch.views.length<2;
    const expected=expectedCount(),prunedN=batch.autoPruned?.length||0,removed=batch.registrations.reduce((n,r)=>n+(r.autoPruned||0),0);
    $('epExpected').disabled=busy;
    $('epBatchSettings').hidden=!many;
    $('epReview').hidden=!expected || (!removed && !batch.review);
    $('epReview').disabled=busy;
    set('epReview',batch.review?'重新自动剔除':'撤销自动剔除');
    const expHint=expected<=0?'留空按自动识别；填后自动按多帧与点阵规律剔除多余误检':
      !batch.views.length?'已预设 '+expected+' 管，上传照片后将自动核对与去噪':
      batch.review?'已撤销自动剔除，当前展示全部候选点':
      batch.rows.length===expected?(removed?'✓ 已匹配预设 '+expected+' 管（各图共剔除 '+removed+' 个观测点，橙色虚线 ×）':'✓ 已匹配预设 '+expected+' 管'):
      batch.rows.length<expected?'⚠ 预设 '+expected+' 管，当前融合 '+batch.rows.length+' 管（少 '+(expected-batch.rows.length)+' 管）':
      '⚠ 预设 '+expected+' 管，当前融合 '+batch.rows.length+' 管（多 '+(batch.rows.length-expected)+' 管）';
    const warning=many?rackWarnings():'';
    $('epExpectedHint').setAttribute('data-warn',String(!!warning || many && expected>0 && batch.views.length>0 && !batch.review && batch.rows.length!==expected));
    set('epExpectedHint',expHint+warning);
    $('epSettings').hidden=$('epLive').hidden=$('epCamera').hidden=many;
    $('epBatchInfo').hidden=!many;
    $('epFile').multiple=many;
    press('epSingle',!many);press('epBatch',many);press('epOverlay',batch.overlay);press('epBadgeMode',batch.badgeSeq);press('epPruneMode',!!batch.pruneMode);
    $('epCanvas').dataset.prune=many && !!batch.pruneMode?'true':'false';
    set('epPruneMode',batch.pruneMode?'结束逐点纠偏':'删误检点 / 恢复');
    set('epBadgeMode',batch.badgeSeq?'标：顺位':'标：排名');
    set('epCameraLabel',starting?'取消开启':stream?'关闭相机':'开启相机');
    set('epOpenLabel',many && batch.views.length?'添加角度':'选择图片');
    set('epProgress','已采集 '+pending+' / '+$('epTarget').value+' 次');
    set('epPending',single.queue.pending.map((p,i)=>'第'+(i+1)+'次 '+score(p.score)).join('　'));
    for(const key in names)press('ep'+key[0].toUpperCase()+key.slice(1),key===reference);
    set('epRefState',Object.keys(pts).map(k=>names[k]).join(' · ')||'未启用');
    const picked=cal?['white','black','red'].filter(k=>cal[k]).map(k=>names[k]+' RGB('+cal[k].rgb.map(Math.round).join(',')+')✓').join(' · '):'';
    set('epRefValues',(picked?'已采样：'+picked+' ｜ ':'')+'合格标准：中性黑最亮 ≤ '+ep.blackMax+'，深色黑笔另查色差与亮度（推荐哑光黑胶带），白比黑三通道差 ≥ 65（推荐纯白无字纸），红校正红度 ≥ 12 且红蓝差 ≥ 10（推荐纯正红胶带/红卡）');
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
      const expected=many?expectedCount():0;
      set('epPrompt',many?(expected?'已预设 '+expected+' 管，拍摄整组管或选择同一排列的多张照片':'拍摄整组管，或选择同一排列的多张照片'):'将一支管的沉淀对准圆心');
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
    const list=many?(view?.allPellets||view?.pellets||[]):(view?.pellets||[]);
    const unmatched=new Set(many?(batch.registrations[batch.index]?.unmatchedRanks||[]):[]);
    for(const p of list){
      if(many && !batch.overlay)break;
      const row=many?batch.rows.find(r=>r.sourceRanks[batch.index]===p.rank):null;
      const focus=many && row?.id===selected;
      const deleted=many && view.pruned?.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<=q.r);
      const miss=deleted || many && unmatched.has(p.rank);
      const badgeRank=row?row.rank:p.rank,badgeText=deleted?'删':miss && batch.registrations[batch.index]?.autoPrunedRanks?.includes(p.rank)?'×':many?(batch.badgeSeq?(row?row.seq:'未'):badgeRank):'';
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
      if(row && labelOf(row.seq) && (focus || batch.badgeSeq)){
        ctx.font=12*unit+'px sans-serif';ctx.textAlign='left';
        const text=labelOf(row.seq).slice(0,18),tx=Math.max(0,Math.min(w-text.length*12*unit,x+r+3*unit));
        ctx.fillStyle='#102438';ctx.fillRect(tx-2*unit,y-8*unit,(text.length*12+4)*unit,16*unit);
        ctx.fillStyle='#fff';ctx.fillText(text,tx,y);
      }
    }
    if(many && hover && batch.overlay){
      const p=hover.point;
      ctx.setLineDash([]);ctx.lineWidth=3*unit;ctx.strokeStyle='#ffec70';
      ctx.beginPath();ctx.ellipse(p.x,p.y,p.a+5*unit,p.b+5*unit,p.angle||0,0,2*Math.PI);ctx.stroke();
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
    const list=rows(),state=active(),total=many?batch.views.length:0,expected=many?expectedCount():0;
    const ordered=many && list.length?list.slice().sort((a,b)=>a.seq-b.seq):[];
    const missingList=total>1?list.filter(p=>p.views<total):[];
    if(!missingList.length)batch.missingOnly=false;
    const shown=(many && batch.missingOnly)?missingList:list;
    const chosen=shown.find(p=>p.id===state.selected)||shown[0]||list[0];
    state.selected=chosen?.id;
    $('epTubeEdit').hidden=!many || !chosen;
    if(many && chosen){$('epTubeName').value=labelOf(chosen.seq);$('epTubeOrder').value=String(chosen.seq);}
    set('epCount',(many && expected>0)?list.length+' / '+expected+' 管':list.length+' 管');
    $('epMissingBar').hidden=!(many && (total>1 || (expected>0 && total>=1)));
    if(many && (total>1 || (expected>0 && total>=1))){
      const prunedN=batch.autoPruned?.length||0;
      const missPart=total>1?(missingList.length?'全匹配 '+(list.length-missingList.length)+' 管 · 缺图 '+missingList.length+' 管':'全部 '+list.length+' 管均完整匹配'):'';
      const expPart=expected>0?(list.length===expected?(prunedN?'✓ 预设 '+expected+' 管已齐（自动剔除 '+prunedN+' 个误检）':'✓ 预设 '+expected+' 管已齐'):
        list.length<expected?'⚠ 预设 '+expected+' 管，实融 '+list.length+' 管（少 '+(expected-list.length)+' 管）':
        '⚠ 预设 '+expected+' 管，实融 '+list.length+' 管（多 '+(list.length-expected)+' 管）'):'';
      set('epMissingSummary',[expPart,missPart].filter(Boolean).join(' · '));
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
      line(detail,'strong',displayTube(chosen)+' · 第 '+chosen.rank+' 名 · 中位数 '+score(chosen.score));
      const gridPos=ordered.find(o=>o.id===chosen.id);
      if(gridPos){
        const position=gridPos.gridRow && gridPos.gridCol?'第 '+gridPos.gridRow+' 行第 '+gridPos.gridCol+' 列':'未定行列，不参与行列分组';
        line(detail,'p','摆放顺位：第 '+gridPos.seq+' 管（'+position+'）');
        line(detail,'p','点「删误检点 / 恢复」后轻触圆圈删除，再点恢复。隔离点和自动剔除点可在纠偏列表强制保留或撤回。');
      }
      if(many && total>1 && chosen.views<total){
        const missed=chosen.viewScores.map((v,i)=>v==null?'图 '+(i+1)+(batch.registrations[i]?.accepted?'（未匹配）':'（整图跳过）'):null).filter(Boolean);
        line(detail,'p','缺失 '+(total-chosen.views)+' 张：'+missed.join('、')).className='epWarn';
      }
      if(many && chosen.outlierFrames?.length)
        line(detail,'p','⚠ 跨帧跳变，请复核图 '+chosen.outlierFrames.join('、')+'，统计仍取中位数').className='epWarn';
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
      for(const text of [p.rank,displayTube(p)+(many && p.outlierFrames?.length?' ⚠':''),score(p.score),p.views>1?score(p.spread):'—',p.views+'/'+(p.target??p.viewScores.length)])
        line(button,'span',text);
      button.onclick=()=>{if(state!==active() || !rows().includes(p) || busy)return;state.selected=p.id;ranking();draw();button.focus?.({preventScroll:true});};
    }
    correctionList();
    if(many){
      $('epView').textContent='';
      const status=batch.views.map((view,i)=>{
        const r=batch.registrations[i];
        const unused=(r?.total||0)-(r?.count||0)-(r?.autoPruned||0)-(r?.quarantined||0);
        const miss=r?.accepted && unused>0?'（未匹配候选 '+unused+' 个）':'';
        const pruned=r?.autoPruned?'（自动剔除误检 '+r.autoPruned+' 个）':'';
        const cal=view.calWarning?'（'+view.calWarning+'）':r?.quarantined?'（低支持隔离 '+r.quarantined+' 管）':'';
        const diff=expected>0 && view.pellets.length!==expected?(view.pellets.length>expected?'（多检 '+(view.pellets.length-expected)+'）':'（少 '+(expected-view.pellets.length)+'）'):'';
        const cards=['white','black','red'].filter(k=>view.calibration?.patches?.[k]).map(k=>({white:'白',black:'黑',red:'红'})[k]);
        const cardStatus=view.calWarning || r?.reason?.includes('色卡')?'色卡异常':cards.length?'色卡已匹配 '+cards.join(''):'色卡未启用';
        const missing=r?.accepted?batch.rows.filter(p=>p.viewScores[i]==null).length:0;
        const label='图 '+(i+1)+' · 检出 '+view.pellets.length+
          (r?.accepted?' / 匹配 '+r.count+' 管'+diff+pruned+miss+(r.projected?'（阵列配准）':''):' 管 · 跳过 · '+r?.reason)+
          ' · '+cardStatus+cal+' · '+(r?.accepted?'纳入统计'+(missing?'（缺 '+missing+' 管）':''):'未纳入统计');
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
  function sortChartItems(items,mode,valueOf){
    const list=items.slice();
    if(mode!=='desc' && mode!=='asc')return list;
    const dir=mode==='desc'?-1:1;
    return list.sort((a,b)=>{
      const va=valueOf(a),vb=valueOf(b),fa=Number.isFinite(va),fb=Number.isFinite(vb);
      if(fa!==fb)return fa?-1:1;
      if(fa && va!==vb)return (va-vb)*dir;
      return a.seq-b.seq;
    });
  }
  function renderChart(ordered,chosenId){
    const box=$('epChartBox');
    if(!many || !ordered?.length){box.hidden=true;$('epChartPlot').innerHTML='';$('epChartKey').innerHTML='';return;}
    box.hidden=false;
    const pts=batch.views[batch.anchorIndex]?.points||{},lineMode=$('epLineMode').value||'both',sortMode=$('epChartSort').value||'seq',st=ep.chartStats(ordered);
    const plotted=sortChartItems(ordered,sortMode,p=>p.score);
    const chartTitle=(sortMode==='desc'?'按红度从高到低柱状图':sortMode==='asc'?'按红度从低到高柱状图':'按摆放顺位红度柱状图')+'（'+plotted.length+' 管）';
    set('epChartTitle',chartTitle);
    set('epChartCal',pts.red?'色卡已校准（红卡=100）':(pts.white||pts.black)?'黑白参考已校准':'未启用色卡校准');
    const left=36,right=64,top=18,bottom=28,minSlot=plotted.length>30?16:22;
    const vw=Math.max(560,plotted.length*minSlot+left+right),vh=196;
    const pw=vw-left-right,ph=vh-top-bottom,yMax=Math.max(10,(st.max||0)*1.12);
    const yOf=v=>(top+ph*(1-Math.max(0,v)/yMax)).toFixed(1);
    const slot=pw/plotted.length,barW=Math.max(6,Math.min(26,slot*.72));
    const grid=[0,yMax/2,yMax].map(v=>`<line class="epChartGrid" x1="${left}" x2="${left+pw}" y1="${yOf(v)}" y2="${yOf(v)}"/><text class="epChartLabel" x="${left-4}" y="${Number(yOf(v))+4}" text-anchor="end">${v.toFixed(0)}</text>`).join('');
    const bars=plotted.map((p,i)=>{
      const x=(left+(i+.5)*slot-barW/2).toFixed(1),y=yOf(p.score),h=Math.max(1,top+ph-Number(y)).toFixed(1);
      const custom=labelOf(p.seq),titleName=custom?'顺位 '+p.seq+' · '+esc(custom):'顺位 '+p.seq;
      return `<rect class="epBar" data-id="${p.id}" data-top="${p.rank<=3}" data-selected="${p.id===chosenId}" x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${h}"><title>${titleName}（第${p.gridRow}行第${p.gridCol}列）· 红度 ${score(p.score)} · 总排名 #${p.rank}</title></rect>`;
    }).join('');
    const xTicks=plotted.map((p,i)=>{
      const x=(left+(i+.5)*slot).toFixed(1),tickLabel=labelOf(p.seq)||p.seq;
      return `<text class="epChartLabel epChartSeq" x="${x}" y="${vh-7}" text-anchor="middle">${esc(tickLabel)}</text>`;
    }).join('');
    const ym=Number(yOf(st.median)),ymean=Number(yOf(st.mean));
    const close=lineMode==='both' && Math.abs(ym-ymean)<12;
    const ymText=(close && ym<=ymean)?ym-5:(close?ym+10:ym+4);
    const ymeanText=(close && ymean<ym)?ymean-5:(close?ymean+10:ymean+4);
    const medLine=lineMode==='mean'?'':`<line class="epChartMedian" x1="${left}" x2="${left+pw}" y1="${ym.toFixed(1)}" y2="${ym.toFixed(1)}"/><text class="epChartMedianText" x="${left+pw+4}" y="${ymText.toFixed(1)}">中位 ${score(st.median)}</text>`;
    const meanLine=lineMode==='median'?'':`<line class="epChartMean" x1="${left}" x2="${left+pw}" y1="${ymean.toFixed(1)}" y2="${ymean.toFixed(1)}"/><text class="epChartMeanText" x="${left+pw+4}" y="${ymeanText.toFixed(1)}">均值 ${score(st.mean)}</text>`;
    $('epChartPlot').innerHTML=`<svg viewBox="0 0 ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${esc(chartTitle)}，中位数 ${score(st.median)}，平均数 ${score(st.mean)}">${grid}${bars}<line class="epChartAxis" x1="${left}" x2="${left+pw}" y1="${top+ph}" y2="${top+ph}"/>${medLine}${meanLine}${xTicks}</svg>`;
    const cur=ordered.find(o=>o.id===chosenId),curName=cur?labelOf(cur.seq):'';
    $('epChartKey').innerHTML=(cur?`<span class="epKeyItem">当前选中<b>${curName?esc(curName)+'（顺位 #'+cur.seq+'）':'顺位 #'+cur.seq}（${cur.gridRow}行${cur.gridCol}列）· 红度 ${score(cur.score)}</b></span>`:'')+
      `<span><span class="epKeyItem">中位数<b>${score(st.median)}</b></span>　<span class="epKeyItem">平均数<b>${score(st.mean)}</b></span>　<span class="epKeyItem">最高<b>${score(st.max)}</b></span>　<span class="epKeyItem">最低<b>${score(st.min)}</b></span></span>`;
  }
  const repDots=['#0f766e','#2563eb','#d97706','#7c3aed','#db2777','#059669'];
  function repSummary(){
    const method=$('epRepMethod').value||'welch',matchMode=batchMatch();
    const ctrl=rep.controlSeq===null?null:rep.controlSeq;
    const rawSummary=ep.summarizeReplicates(rep.list,{controlSeq:ctrl,controlName:rep.controlName,method,matchMode,labels:rep.labels});
    if(matchMode==='name'){
      if(rawSummary.controlSeq!=null){rep.controlSeq=rawSummary.controlSeq;rep.controlName=rawSummary.controlName;}
      else if(rep.controlSeq===undefined && rawSummary.rows.length){
        rep.controlSeq=rawSummary.rows[0].seq;rep.controlName=rawSummary.rows[0].name;
        return ep.summarizeReplicates(rep.list,{controlSeq:rep.controlSeq,controlName:rep.controlName,method,matchMode,labels:rep.labels});
      }
      return rawSummary;
    }
    if(rep.controlSeq===undefined && rawSummary.rows.length){
      rep.controlSeq=rawSummary.rows[0].seq;
      return ep.summarizeReplicates(rep.list,{controlSeq:rep.controlSeq,method,labels:rep.labels});
    }
    return rawSummary;
  }
  function renderReplicates(){
    groupSummary=null;
    let hint='';
    if(groupMode && many){
      try{
        groupSummary=ep.summarizeTubes(batch.rows,{mode:groupMode,size:Number($('epGroupSize').value),
          labels:tubeLabels(),controlSeq:groupState.controlSeq,controlName:groupState.controlName});
        groupState.controlSeq=groupSummary.controlSeq;
        hint='每管计一个点，多帧仅用于融合。'+
          (groupSummary.unassigned.length?'未定行列，已排除 '+groupSummary.unassigned.map(n=>'#'+n).join('、')+'。':'')+
          groupSummary.rows.map(r=>r.name+' (n='+r.n+') '+r.tubes.map(t=>'#'+t).join('、')).join(' · ');
      }catch(error){hint=error.message;}
      $('epRepCsv').disabled=busy || !groupSummary?.rows.length;
    }
    set('epGroupPreview',hint);
    const state=statsState(),list=groupMode?(groupSummary?.replicates||[]):rep.list;
    const box=$('epRepBox');
    if(!many || !list.length){
      box.hidden=true;$('epRepChips').textContent='';$('epRepPlot').innerHTML='';$('epRepKey').innerHTML='';$('epRepTable').textContent='';
      return;
    }
    box.hidden=false;
    let summary;
    try{summary=groupSummary||repSummary();}
    catch(error){
      $('epRepCsv').disabled=true;
      $('epRepPlot').innerHTML='';$('epRepTable').textContent='';
      set('epRepSub',error.message);notice(error.message);return;
    }
    const owner=batch,view=current();
    const activeSummary=()=>many && !busy && owner===batch && view===current() && state===statsState();
    const errMode=$('epRepErr').value||'sd',adjust=$('epRepAdjust').value||'bh',fmtP=p=>p==null?'—':p<.0001?'<0.0001':p.toFixed(4);
    const metric=groupMode?'score':($('epRepMetric').value||'score'),byRank=metric==='rank';
    const statOf=r=>byRank?r.rankStats:r;
    const rankNum=v=>Number.isFinite(v)?(Number.isInteger(v)?String(v):v.toFixed(1).replace(/\.0$/,'')):'—';
    const fmtStat=(v,unit='')=>Number.isFinite(v)?v.toFixed(2)+unit:'—';
    const errOf=r=>groupMode && r.n<2?null:errMode==='sem'?(r.sem||0):(r.sd||0);
    set('epRepTitle',groupMode?'同图重复（'+summary.rows.length+' 个样品 · '+batch.rows.length+' 管）':
      (byRank?'跨批次内排名散点柱状图（':'多次重复散点柱状图（')+list.length+' 批 · '+summary.rows.length+' 管）');
    const metricTag=byRank?'各批次内名次（1=最红） · ':'';
    set('epRepSub',!groupMode && list.length<2?'再保存 1 组即可做重复统计检验':
      summary.controlSeq!=null?'已选 '+esc(summary.rows.find(r=>r.seq===summary.controlSeq)?.name||'#'+summary.controlSeq)+' 为对照（'+metricTag+(summary.method==='paired'?'配对 t 检验':'Welch t 检验')+' · '+(adjust==='raw'?'原始 p':'BH 校正 q')+'）':'当前仅展示'+(byRank?'跨批名次均值与各批离散点':'均值与离散点'));
    const countSet=new Set((summary.batchCounts||[]).filter(n=>n>0));
    const countWarn=byRank && countSet.size>1?' ⚠ 各批有效管数不同（'+(summary.batchCounts||[]).join('/')+' 管），名次按各批实际管数排。':'';
    const designNote=groupMode?rackWarnings()+' 仅独立重复适用 Welch 检验。':
      byRank?'按各批次内部红度排序（第 1 名 = 该批最红，越靠前柱越高），可消除培养时间差异导致的基线漂移。'+countWarn:
      batchMatch()==='name'?'按样品名称跨批合并，可比较不同管数或不同摆法的批次（请为每批先编好相同样品名）。':'按首组管位配对，请保持摆放方向。';
    set('epRepNote',designNote+(adjust==='raw'?'当前不作多重校正，柱上星号与标红均依据原始 p < 0.05。':'柱上依次为原始 p / BH q 星号，着色依据 BH q < 0.05。复核项见表格。'));
    const chips=$('epRepChips');chips.textContent='';
    if(!groupMode)list.forEach((item,idx)=>{
      const chip=document.createElement('span');chip.className='epRepChip';
      const dot=document.createElement('span');dot.textContent='●';dot.style.color=repDots[idx%repDots.length];
      const txt=document.createElement('span');txt.textContent=item.name+'（'+item.items.length+'管）'+(item.scaleWarning?' ⚠ 校准基准不同，请复核':'');
      const del=document.createElement('button');del.type='button';del.textContent='×';del.setAttribute('aria-label','移除'+item.name);
      del.onclick=()=>{
        if(!activeSummary() || groupMode || list!==rep.list || list[idx]!==item)return;
        list.splice(idx,1);saveRepStorage();
        if(!list.length && batch.views.length)commitBatch(batch.views,batch.index,batch.frame);
        else{controls();renderReplicates();}
      };
      chip.append(dot);chip.append(txt);chip.append(del);chips.append(chip);
    });
    const ctrlSel=$('epRepControl');ctrlSel.textContent='';
    const addOpt=(val,label)=>{const o=document.createElement('option');o.value=val;o.textContent=label;ctrlSel.append(o);};
    addOpt('','不检验（仅均值）');
    for(const r of summary.rows){
      const st=statOf(r);
      addOpt(String(r.seq),r.name+(r.name==='#'+r.seq?'':'（#'+r.seq+'）')+(byRank?' · 平均第 '+score(st.mean)+' 名':' · 均值 '+score(st.mean)));
    }
    ctrlSel.value=summary.controlSeq!=null?String(summary.controlSeq):'';
    if(!summary.rows.length)return;
    const repSort=$('epRepSort').value||'seq';
    const plotRows=sortChartItems(summary.rows,repSort,r=>{
      const st=statOf(r);
      return byRank?(Number.isFinite(st.mean)?-st.mean:null):st.mean;
    });
    if(state.selectedSeq==null || !plotRows.some(r=>r.seq===state.selectedSeq))state.selectedSeq=plotRows[0].seq;
    const left=byRank?46:38,right=28,top=34,bottom=30,minSlot=56;
    const vw=Math.max(560,plotRows.length*minSlot+left+right),vh=230;
    const pw=vw-left-right,ph=vh-top-bottom,slot=pw/plotRows.length,barW=Math.max(8,Math.min(28,slot*.68));
    const maxRank=Math.max(2,summary.maxRank||plotRows.length),rankFloor=maxRank+.5,rankCeil=1-Math.max(.6,(rankFloor-1)*.22);
    const maxVal=byRank?0:plotRows.reduce((m,r)=>Math.max(m,Number.isFinite(r.mean)?r.mean+errOf(r):0,...r.valid),0);
    const yMax=Math.max(10,maxVal*1.2);
    const yOf=v=>byRank?(top+ph*(v-rankCeil)/(rankFloor-rankCeil)).toFixed(1):(top+ph*(1-Math.max(0,v)/yMax)).toFixed(1);
    const tickVals=byRank?[...new Set([1,Math.round((1+maxRank)/2),maxRank])]:[0,yMax/2,yMax];
    const grid=tickVals.map(v=>`<line class="epChartGrid" x1="${left}" x2="${left+pw}" y1="${yOf(v)}" y2="${yOf(v)}"/><text class="epChartLabel" x="${left-4}" y="${Number(yOf(v))+4}" text-anchor="end">${byRank?'第'+v+'名':v.toFixed(0)}</text>`).join('');
    const significance=st=>[
      st.pairs!=null?'配对 n='+st.pairs:'',
      st.diagnostic || (st.p!=null?'原始 p='+fmtP(st.p)+' '+st.stars+' · BH q='+fmtP(st.q)+' '+st.qStars:'')
    ].filter(Boolean).join(' · ');
    const svgBars=plotRows.map((r,i)=>{
      const st=statOf(r),series=byRank?r.ranks:r.scores;
      const err=errOf(st)??0,cx=left+(i+.5)*slot,x=cx-barW/2;
      const meanVal=Number.isFinite(st.mean)?st.mean:(byRank?rankFloor:0);
      const y=Number(yOf(meanVal)),h=Math.max(1,top+ph-y);
      const eTop=Number(yOf(byRank?Math.max(rankCeil,meanVal-err):meanVal+err));
      const eBot=Number(yOf(byRank?Math.min(rankFloor,meanVal+err):Math.max(0,meanVal-err)));
      const sigVal=adjust==='raw'?st.p:st.q;
      const sigUp=!st.isControl && Number.isFinite(sigVal) && sigVal<.05 && (byRank?st.diff<0:st.diff>0);
      const sigAttr=sigUp?'up':'';
      const tip=byRank
        ?`${esc(r.name)} · 平均第 ${score(st.mean)} ± ${score(errOf(st))} 名（n=${st.n}批）${esc(significance(st))}`
        :`${esc(r.name)} · 均值 ${score(st.mean)} ± ${score(errOf(st))}（n=${st.n}）${esc(significance(st))}`;
      const bar=`<rect class="epRepBar" data-seq="${r.seq}" data-control="${st.isControl}" data-sig="${sigAttr}" data-selected="${r.seq===state.selectedSeq}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}"><title>${tip}</title></rect>`;
      const whisker=st.n>=2?`<line class="epRepErr" x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${eTop.toFixed(1)}" y2="${eBot.toFixed(1)}"/><line class="epRepErr" x1="${(cx-4).toFixed(1)}" x2="${(cx+4).toFixed(1)}" y1="${eTop.toFixed(1)}" y2="${eTop.toFixed(1)}"/><line class="epRepErr" x1="${(cx-4).toFixed(1)}" x2="${(cx+4).toFixed(1)}" y1="${eBot.toFixed(1)}" y2="${eBot.toFixed(1)}"/>`:'';
      const pts=series.map((v,idx)=>Number.isFinite(v)?{v,idx}:null).filter(Boolean);
      const dots=pts.map((pt,k)=>{
        const dx=pts.length<=1?0:((k/(pts.length-1))-.5)*Math.min(barW*.68,12);
        const dotTip=byRank
          ?`${esc(list[pt.idx].name)} · ${esc(r.name)}: 第${rankNum(pt.v)}名（红度 ${score(r.scores[pt.idx])}）`
          :`${esc(list[pt.idx].name)} · ${esc(r.name)}: ${score(pt.v)}`;
        return `<circle class="epRepDot" data-seq="${r.seq}" cx="${(cx+dx).toFixed(1)}" cy="${yOf(pt.v)}" r="3.2" fill="${repDots[pt.idx%repDots.length]}"><title>${dotTip}</title></circle>`;
      }).join('');
      const topDot=pts.length?Math.min(...pts.map(pt=>Number(yOf(pt.v)))):y;
      const topMark=Math.min(y,eTop,topDot)-6;
      const level=st.isControl?'ctrl':(Number.isFinite(sigVal) && sigVal<.05?'sig':'');
      const mark=st.diagnostic?'复核':adjust==='raw'?st.stars:st.p!=null?st.stars+'/'+st.qStars:st.stars;
      const sigTxt=mark!=='—'?`<text class="epRepSig" data-level="${level}" x="${cx.toFixed(1)}" y="${Math.max(12,topMark).toFixed(1)}" text-anchor="middle">${esc(mark)}</text>`:'';
      const tick=`<text class="epChartLabel epChartSeq" x="${cx.toFixed(1)}" y="${vh-8}" text-anchor="middle">${esc(r.name)}</text>`;
      return bar+whisker+dots+sigTxt+tick;
    }).join('');
    $('epRepPlot').innerHTML=`<svg viewBox="0 0 ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${byRank?'跨批次内排名散点柱状图':'多次重复散点柱状图'}">${grid}${svgBars}<line class="epChartAxis" x1="${left}" x2="${left+pw}" y1="${top+ph}" y2="${top+ph}"/></svg>`;
    const sel=summary.rows.find(r=>r.seq===state.selectedSeq)||summary.rows[0],selSt=sel?statOf(sel):null;
    const dotKey=list.map((item,idx)=>`<span class="epKeyItem"><span style="color:${repDots[idx%repDots.length]}">●</span> ${esc(item.name)}</span>`).join(' ');
    const selDetail=sel?(byRank
      ?`<span class="epKeyItem">选中 <b>${esc(sel.name)}</b>：平均第 ${score(selSt.mean)} ± ${score(errOf(selSt))} 名（中位第 ${rankNum(selSt.median)} 名） ｜ 各批名次 [${sel.ranks.map(v=>v==null?"—":rankNum(v)).join(', ')}] ｜ ${esc(significance(selSt))}</span>`
      :`<span class="epKeyItem">选中 <b>${esc(sel.name)}</b>：${score(selSt.mean)} ± ${score(errOf(selSt))} ｜ 各次 [${sel.scores.map(v=>v==null?"—":score(v)).join(', ')}] ｜ ${esc(significance(selSt))}</span>`):'';
    $('epRepKey').innerHTML=`<span>${dotKey}</span><span>${selDetail}</span>`;
    if(sel && !groupMode)$('epRepNameInput').value=batchMatch()==='name'?sel.name:(rep.labels[sel.seq]||'');
    $('epRepNameApply').onclick=()=>{
      if(!activeSummary() || groupMode || !sel || list!==rep.list)return;
      const v=$('epRepNameInput').value.trim();
      if(batchMatch()==='name'){
        const oldName=sel.name,nextName=v||('#'+sel.seq);
        for(const item of rep.list){
          for(const row of item.items||[]){
            const cur=(typeof row.name==='string' && row.name.trim())||(typeof rep.labels?.[row.seq]==='string' && rep.labels[row.seq].trim())||('#'+row.seq);
            if(cur===oldName)row.name=nextName;
          }
        }
        if(rep.controlName===oldName)rep.controlName=nextName;
        saveRepStorage();renderReplicates();return;
      }
      if(v)rep.labels[sel.seq]=v;else delete rep.labels[sel.seq];
      saveRepStorage();renderReplicates();
    };
    const tbody=$('epRepTable');tbody.textContent='';
    for(const r of plotRows){
      const st=statOf(r);
      const rowEl=document.createElement('div');
      rowEl.className='epRepLine epRepRow';
      rowEl.setAttribute('aria-pressed',r.seq===state.selectedSeq);
      if(st.isControl)rowEl.dataset.control='true';
      rowEl.onclick=e=>{if(activeSummary() && e.target?.className!=='epCtrlBtn'){state.selectedSeq=r.seq;renderReplicates();}};
      const addSpan=(text,cls,attr)=>{const s=document.createElement('span');if(cls)s.className=cls;if(attr)s.setAttribute(attr[0],attr[1]);s.textContent=text;rowEl.append(s);return s;};
      addSpan(groupMode?r.name+" · n="+st.n:r.name+(r.name==='#'+r.seq?'':' (#'+r.seq+')'));
      addSpan(fmtStat(st.mean)+' ± '+score(errOf(st))+(byRank?' 名':''));
      addSpan(st.diff==null?'—':(st.diff>=0?'+':'')+st.diff.toFixed(2)+(byRank?' 名':''));
      addSpan(significance(st)||'—');
      const sigCell=st.isControl?'对照':adjust==='raw'?st.stars:st.stars+' / '+st.qStars;
      const sigHit=Number.isFinite(adjust==='raw'?st.p:st.q) && (adjust==='raw'?st.p:st.q)<.05;
      addSpan(sigCell,'epSigTag',sigHit?['data-level','sig']:null);
      const op=document.createElement('span');
      const btn=document.createElement('button');btn.type='button';btn.className='epCtrlBtn';
      btn.textContent=st.isControl?'当前对照':'设为对照';
      btn.onclick=e=>{e.stopPropagation?.();if(!activeSummary())return;state.selectedSeq=r.seq;selectControl(r.seq,r.name);};
      op.append(btn);rowEl.append(op);tbody.append(rowEl);
    }
  }
  function renderBatchRename(){
    const box=$('epBatchNameBox'),seqs=currentSeqs();
    if(!many || !seqs.length){box.hidden=true;return;}
    const parsed=ep.parseBatchLabels($('epBatchNameInput').value,seqs,{
      delimiter:$('epBatchNameDelim').value||'auto',
      startSeq:$('epBatchNameStart').value
    });
    if(!parsed.items.length){
      set('epBatchNameDetect','支持粘贴换行、逗号、顿号、分号、Tab、空格等，自动识别分隔符');
      $('epBatchNamePreview').setAttribute('data-warn','false');
      set('epBatchNamePreview','输入或粘贴一组编号后将自动预览分隔识别与对应管位（共 '+seqs.length+' 个顺位）。');
      $('epBatchNameApply').disabled=true;
      return;
    }
    set('epBatchNameDetect','识别结果：'+parsed.delimiterLabel+'（共解析 '+parsed.items.length+' 项）');
    const previewList=parsed.assignments.length<=5?
      parsed.assignments.map(a=>'#'+a.seq+'→'+a.name).join(' · '):
      parsed.assignments.slice(0,4).map(a=>'#'+a.seq+'→'+a.name).join(' · ')+' … #'+parsed.assignments[parsed.assignments.length-1].seq+'→'+parsed.assignments[parsed.assignments.length-1].name;
    const warn=parsed.overflow>0?'（多出 '+parsed.overflow+' 项已忽略）':!parsed.assignments.length?'（起始顺位超出当前范围）':'';
    $('epBatchNamePreview').setAttribute('data-warn',String(parsed.overflow>0 || !parsed.assignments.length));
    set('epBatchNamePreview',(parsed.assignments.length?'将更新 '+parsed.assignments.length+' 管：'+previewList:'无匹配顺位')+warn);
    $('epBatchNameApply').disabled=busy || !parsed.assignments.length;
  }
  function openBatchRename(){
    const seqs=currentSeqs();
    if(!many || busy || !seqs.length)return;
    const box=$('epBatchNameBox');
    box.hidden=!box.hidden;
    if(!box.hidden){
      renderBatchRename();
      $('epBatchNameInput').focus?.({preventScroll:true});
    }
  }
  function render(){
    ranking();showFrame(active().frame);renderReplicates();renderBatchRename();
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
    if(expectedTimer!=null){
      clearTimeout(expectedTimer);expectedTimer=null;
      $('epExpected').value=committedExpected||'';
    }
    reference='';many=batchMode;batch.pruneMode=false;clearHover();
    $('epBatchNameBox').hidden=true;notice('');render();
  }
  $('epTab').onclick=()=>{
    $('plateWorkspace').hidden=true;$('epWorkspace').hidden=false;
    press('plateTab',false);press('epTab',true);render();
  };
  $('plateTab').onclick=()=>{
    if(!visible())return;
    clearHover();stop();$('plateWorkspace').hidden=false;$('epWorkspace').hidden=true;
    press('plateTab',true);press('epTab',false);
  };
  $('epBatch').onclick=()=>switchMode(true);
  $('epSingle').onclick=()=>switchMode(false);
  $('epTarget').oninput=controls;
  $('epRefSingle').onchange=controls;
  $('epMissingOnly').onclick=()=>{if(!canEdit())return;batch.missingOnly=!batch.missingOnly;ranking();};
  $('epBadgeMode').onclick=()=>{if(!canEdit())return;batch.badgeSeq=!batch.badgeSeq;controls();draw();ranking();};
  $('epPruneMode').onclick=()=>{
    if(!canEdit())return;
    clearHover();
    batch.pruneMode=!batch.pruneMode;
    if(batch.pruneMode){
      reference='';
      if(!batch.overlay)batch.overlay=true;
      notice('逐点纠偏：实线点可删除，已删点再点恢复；虚线珊瑚点可强制保留。鼠标悬停或下方列表可核对目标。');
    }else notice('');
    controls();draw();
  };
  $('epRestorePruned').onclick=()=>{
    const idx=batch.index,v=batch.views[idx];
    if(!canEdit() || !v.pruned?.length)return;
    batch.views[idx]={...v,pruned:[],pellets:v.allPellets};
    notice('已恢复当前照片全部自动检出点。');
    applyCorrections();clearHover();render();
  };
  function commitExpected(){
    clearTimeout(expectedTimer);expectedTimer=null;
    const n=readExpected(),field=$('epExpected');
    if(field.validity?.badInput || (field.value && !n)){
      field.value=committedExpected||'';notice('预设管数请填写正整数或留空。');controls();return;
    }
    if(n===committedExpected){controls();return;}
    const persist=()=>{
      committedExpected=n;
      try{if(n)globalThis.localStorage?.setItem(expectedStoreKey,String(n));else globalThis.localStorage?.removeItem?.(expectedStoreKey);}catch{}
    };
    if(!batch.views.length){persist();render();return;}
    return run(async()=>{
      const views=[];
      try{
        for(const v of batch.views){
          const refreshed=ep.withExpected(v,n)||ep.withExpected(v,n,await frameOf(v));
          const allPellets=refreshed.pellets;
          views.push({...refreshed,allPellets,pellets:applyPruned(allPellets,v.pruned)});
        }
      }catch(error){field.value=committedExpected||'';throw error;}
      persist();commitBatch(views,batch.index,batch.frame);
    });
  }
  $('epExpected').oninput=()=>{
    if(!many || busy)return;
    clearTimeout(expectedTimer);
    if(!batch.views.length)return commitExpected();
    expectedTimer=setTimeout(commitExpected,300);
    controls();
  };
  $('epExpected').onchange=()=>{if(many && !busy)return commitExpected();};
  $('epReview').onclick=()=>{
    if(!canEdit())return;
    notice('');
    commitBatch(batch.views,batch.index,batch.frame,batch.points,{review:!batch.review});
  };
  $('epOrderMode').onchange=()=>{
    if(!many || busy || (!groupMode && rep.list[0]?.layout))return;
    if(many && batch.views.length){batch.selected=null;commitBatch(batch.views,batch.index,batch.frame);}
    else ranking();
  };
  $('epChartSort').onchange=ranking;
  $('epLineMode').onchange=ranking;
  $('epChartPlot').onclick=event=>{
    const id=event.target?.dataset?.id||event.target?.getAttribute?.('data-id');
    if(!canEdit() || !batch.rows.some(p=>p.id===id))return;
    batch.selected=id;ranking();draw();
  };
  $('epGroupMode').onchange=()=>{
    if(!many || busy)return;
    const next=$('epGroupMode').value;
    if(!!next!==!!groupMode){
      batch[groupMode?'groupOrder':'batchOrder']=$('epOrderMode').value;
      $('epOrderMode').value=batch[next?'groupOrder':'batchOrder']||$('epOrderMode').value;
    }
    $('epBatchNameBox').hidden=true;
    if(!groupMode){savedMethod=$('epRepMethod').value;savedMetric=$('epRepMetric').value;}
    groupMode=next;
    $('epRepMethod').value=next?'welch':(savedMethod||'welch');
    $('epRepMetric').value=next?'score':(savedMetric||'score');
    if(!next && batchMatch()==='layout' && rep.list[0]?.layout)$('epOrderMode').value=rep.list[0].orderMode;
    resetGroupSelection();notice('');
    if(batch.views.length)commitBatch(batch.views,batch.index,batch.frame);
    else render();
  };
  $('epMatchMode').onchange=()=>{
    if(!many || busy || groupMode)return;
    rep.matchMode=$('epMatchMode').value==='name'?'name':'layout';
    saveRepStorage();clearHover();
    if(batch.views.length){applyCorrections();notice('');render();}
    else render();
  };
  $('epUseNameMatch').onclick=()=>{
    if(!many || busy || groupMode)return;
    rep.matchMode='name';$('epMatchMode').value='name';
    saveRepStorage();clearHover();applyCorrections();
    notice('已切换为「按样品名称跨批 / 独立分析本批」：本批 '+batch.rows.length+' 管已独立识别，可改编号后保存或直接导出。');
    render();
  };
  $('epDropOldReps').onclick=()=>{
    if(!many || busy || groupMode || !rep.list.length)return;
    if(typeof window.confirm==='function' && !window.confirm('清空之前保存的 '+rep.list.length+' 组重复数据，并按新批次重新分析当前照片？'))return;
    rep={list:[],controlSeq:undefined,controlName:null,matchMode:'layout',selectedSeq:null,labels:{},nextNum:1};
    saveRepStorage();clearHover();applyCorrections();
    notice('已清空旧重复，当前批已独立识别 '+batch.rows.length+' 管。');
    render();
  };
  $('epGroupSize').oninput=()=>{if(!many || busy)return;resetGroupSelection();renderReplicates();};
  $('epRepMetric').onchange=renderReplicates;
  $('epRepControl').onchange=()=>{
    if(!many || busy)return;
    const v=$('epRepControl').value;
    selectControl(v===''?null:Number(v));
  };
  $('epRepMethod').onchange=renderReplicates;
  $('epRepAdjust').onchange=renderReplicates;
  $('epRepErr').onchange=renderReplicates;
  $('epRepSort').onchange=renderReplicates;
  $('epRepPlot').onclick=event=>{
    if(!many || busy)return;
    const seq=event.target?.dataset?.seq||event.target?.getAttribute?.('data-seq');
    if(!seq)return;
    statsState().selectedSeq=Number(seq);renderReplicates();
  };
  $('epChartBatchName').onclick=openBatchRename;
  $('epRepBatchName').onclick=openBatchRename;
  $('epBatchNameClose').onclick=()=>{$('epBatchNameBox').hidden=true;};
  $('epBatchNameInput').oninput=renderBatchRename;
  $('epBatchNameDelim').onchange=renderBatchRename;
  $('epBatchNameStart').oninput=renderBatchRename;
  $('epBatchNameFill').onclick=()=>{
    if(!many || busy || $('epBatchNameBox').hidden)return;
    const seqs=currentSeqs();
    if(!seqs.length)return;
    $('epBatchNameInput').value=seqs.map(s=>labelOf(s)||'#'+s).join('\n');
    $('epBatchNameStart').value=String(seqs[0]);
    renderBatchRename();
  };
  $('epBatchNameReset').onclick=()=>{
    if(!many || busy || $('epBatchNameBox').hidden)return;
    if(groupMode){batch.groupLabels={};resetGroupSelection();}
    else if(batchMatch()==='name')batch.nameLabels={};
    else{rep.labels={};saveRepStorage();}
    $('epBatchNameInput').value='';
    notice('已清除全部自定义编号，恢复默认 #1–#'+(currentSeqs().slice(-1)[0]||1)+'。');
    render();
  };
  $('epBatchNameApply').onclick=()=>{
    if(!many || busy || $('epBatchNameBox').hidden)return;
    const seqs=currentSeqs();
    const parsed=ep.parseBatchLabels($('epBatchNameInput').value,seqs,{
      delimiter:$('epBatchNameDelim').value||'auto',
      startSeq:$('epBatchNameStart').value
    });
    if(!parsed.assignments.length)return;
    for(const {seq,name} of parsed.assignments)tubeLabels()[seq]=name;
    if(groupMode)resetGroupSelection();else saveRepStorage();
    $('epBatchNameBox').hidden=true;
    notice('已按「'+parsed.delimiterLabel+'」批量修改 '+parsed.assignments.length+' 个编号。');
    render();
  };
  $('epOverlay').onclick=()=>{if(!canEdit())return;clearHover();batch.overlay=!batch.overlay;press('epOverlay',batch.overlay);draw();};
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

  function detectSynced(frame,pts,template){
    if(Object.keys(template).some(k=>!pts[k]))throw Error('未匹配全部参考色');
    return ep.detect(frame,pts,false,expectedCount());
  }
  function applyCorrections(){
    if(!batch.baseFusion)return;
    const corrected=ep.correctFusion(batch.baseFusion,batch.views);
    batch.beforeAlignment=corrected.rows.length;
    batch.layoutOK=false;
    Object.assign(batch,corrected,{rows:[]});
    const layout=!groupMode && batchMatch()==='layout' && rep.list[0]?.layout;
    batch.layoutBlocked=false;
    let rows=corrected.rows;
    try{
      ep.checkSeq(rows);
      if(layout){
        ep.checkSeq(layout);
        // Cache only the geometric correspondence, never a previous score
        // or a set of visible rows. Hidden slots still own their numbers.
        const base=batch.baseFusion.rows;
        const extra=rows.filter(p=>!base.some(q=>q.seq===p.seq));
        const key=extra.map(p=>p.seq).sort().join(',');
        if(batch.alignment?.layout!==layout || batch.alignment.key!==key){
          const slots=base.concat(extra).map(p=>({...p,localSeq:p.seq}));
          const aligned=ep.alignReplicate(layout,slots);
          batch.alignment={layout,key,map:new Map((aligned||[]).map(p=>[p.localSeq,p]))};
        }
        rows=rows.flatMap(p=>{
          const slot=batch.alignment.map.get(p.seq);
          if(!slot)return [];
          const {seq,gridRow,gridCol}=slot;
          return [{...p,seq,id:'#'+seq,gridRow,gridCol}];
        });
        if(rows.length<Math.ceil(layout.length*.6)){
          batch.layoutBlocked=true;
          throw Error('当前批（'+corrected.rows.length+' 管）与已保存「'+rep.list[0].name+'（'+layout.length+' 管）」管位不匹配；可在右侧切「按名称跨批 / 独立分析本批」或「清空旧重复」。');
        }
        if(rows.length!==corrected.rows.length){
          batch.registrations.forEach((reg,i)=>{
            if(!reg.accepted)return;
            const visible=rows.filter(p=>p.sourceRanks[i]!=null).sort((a,b)=>a.sourceRanks[i]-b.sourceRanks[i]);
            visible.forEach((p,k)=>p.viewRanks[i]=k+1);
            const kept=new Set(visible.map(p=>p.sourceRanks[i]));
            reg.count=visible.length;
            reg.unmatchedRanks=batch.views[i].pellets.filter(p=>!kept.has(p.rank)).map(p=>p.rank);
          });
        }
      }else{
        const map=groupMode?batch.groupSeqMap:batch.seqMap;
        rows=rows.map(p=>{
          const seq=map[p.seq]||p.seq;
          return {...p,seq,id:'#'+seq};
        });
      }
      ep.checkSeq(rows);
      batch.rows=rows.map((p,i)=>({...p,rank:i+1}));
      batch.layoutOK=true;
    }catch(error){notice(error.message);}
  }
  function pointState(point){
    const view=current(),i=batch.index;
    const deleted=view.pruned?.some(q=>Math.hypot(point.x-q.x,point.y-q.y)<=q.r);
    const forced=view.kept?.some(q=>Math.hypot(point.x-q.x,point.y-q.y)<=q.r);
    const row=batch.rows.find(r=>r.sourceRanks[i]===point.rank);
    const quarantined=batch.quarantined?.some(r=>r.viewRanks?.[i]===point.rank);
    const auto=batch.registrations[i]?.autoPrunedRanks?.includes(point.rank);
    const status=deleted?'手动已删点':forced?'强制保留点':row?'有效管':quarantined?'低支持隔离点':auto?'算法自动剔除点':'未匹配候选点';
    const action=deleted?'恢复':forced?'撤回强制保留':quarantined || auto?'强制保留':'删除';
    const target=row?displayTube(row)+' · 顺位 '+row.seq:'图 '+(i+1)+' 候选第 '+point.rank+' 名';
    return {point,row,status,action,text:status+'：'+target+' · 红度 '+score(point.score)+' · 点击将'+action};
  }
  function hitTarget(event){
    if(!canEdit() || !batch.frame || reference || !batch.overlay)return null;
    const box=canvas.getBoundingClientRect(),view=current();
    const x=(event.clientX-box.left)/box.width*view.width,y=(event.clientY-box.top)/box.height*view.height;
    const dist=p=>Math.hypot(x-p.x,y-p.y),list=view.allPellets||view.pellets;
    const label=labels.find(q=>dist(q)<=q.r),hit=label?list.find(p=>p.rank===label.pelletRank):list.reduce((a,b)=>!a || dist(b)<dist(a)?b:a,null);
    return hit && (label || dist(hit)<=Math.max(hit.a*1.7,Math.min(view.width,view.height)*.018))?pointState(hit):null;
  }
  function togglePoint(point){
    if(!canEdit() || !current().allPellets.includes(point))return;
    const hit=pointState(point),v=current(),near=q=>Math.hypot(point.x-q.x,point.y-q.y)<=q.r;
    const decision={x:point.x,y:point.y,r:Math.max(4,Math.min(point.a*1.3,12))};
    let pruned=v.pruned||[],kept=v.kept||[];
    if(hit.action==='恢复')pruned=pruned.filter(q=>!near(q));
    else if(hit.action==='撤回强制保留')kept=kept.filter(q=>!near(q));
    else if(hit.action==='删除')pruned=[...pruned,decision];
    else kept=[...kept,decision];
    batch.views[batch.index]={...v,pruned,kept,pellets:applyPruned(v.allPellets||v.pellets,pruned)};
    applyCorrections();clearHover();
    if(batch.layoutOK)notice('已'+hit.action+'：'+hit.text.split(' · ')[0]+'。');
    if(hit.action==='强制保留'){hover=pointState(point);set('epHoverHint',hover.text);}
    render();
  }
  function correctionList(){
    const list=$('epCorrectionList');list.textContent='';
    const owner=batch,view=current();
    $('epCorrections').hidden=true;
    if(!many || !view){set('epCorrectionsSummary','');clearHover();return;}
    const candidates=view.allPellets.map(pointState).filter(h=>h.status!=='有效管');
    $('epCorrections').hidden=!candidates.length;
    set('epCorrectionsSummary','逐点纠偏（当前图 '+candidates.length+' 点）');
    for(const hit of candidates){
      const button=document.createElement('button');button.type='button';button.className='textbtn';
      button.textContent=hit.text;button.dataset.rank=String(hit.point.rank);
      button.onclick=()=>{if(canEdit(owner,view))togglePoint(hit.point);};
      button.onmouseenter=()=>{if(!canEdit(owner,view))return;hover=pointState(hit.point);set('epHoverHint',hover.text);draw();};
      button.onmouseleave=()=>{if(canEdit(owner,view)){clearHover();draw();}};
      list.append(button);
    }
  }
  canvas.onmousemove=event=>{
    if(!canEdit())return;
    const next=hitTarget(event);
    if(hover?.point===next?.point)return;
    hover=next;set('epHoverHint',next?next.text+(batch.pruneMode?'':'（先开启「删误检点 / 恢复」执行）'):correctionHelp);draw();
  };
  canvas.onmouseleave=$('epCorrectionList').onmouseleave=()=>{if(canEdit()){clearHover();draw();}};
  $('epTubeNameApply').onclick=()=>{
    const p=batch.rows.find(p=>p.id===batch.selected);if(!canEdit() || !p || !validOutput())return;
    const name=$('epTubeName').value.trim();if(name)tubeLabels()[p.seq]=name;else delete tubeLabels()[p.seq];
    if(!groupMode)saveRepStorage();else if(groupMode==='name')resetGroupSelection();
    clearHover();render();
  };
  $('epTubeName').onkeydown=e=>{if(e.key==='Enter')$('epTubeNameApply').click();};
  $('epTubeOrderApply').onclick=()=>{
    const p=batch.rows.find(p=>p.id===batch.selected),target=Number($('epTubeOrder').value);
    if(!canEdit() || !p || !validOutput())return;
    if(!Number.isSafeInteger(target) || target<1 || !batch.rows.some(p=>p.seq===target)){notice('请输入当前已有的摆放顺位。');return;}
    const from=p.seq;if(from===target)return;
    const swap=n=>n===from?target:n===target?from:n;
    // Compose the transposition with every non-identity link, including
    // invisible slots. Unmentioned original positions remain identities.
    if(groupMode || !rep.list[0]?.layout || batchMatch()==='name'){
      const map=groupMode?batch.groupSeqMap:batch.seqMap;
      for(const n of new Set([...Object.keys(map).map(Number),from,target])){
        const value=swap(map[n]||n);
        if(value===n)delete map[n];else map[n]=value;
      }
    }
    const labels=tubeLabels(),a=labels[from],b=labels[target];
    if(b==null)delete labels[from];else labels[from]=b;
    if(a==null)delete labels[target];else labels[target]=a;
    if(!groupMode && batchMatch()==='layout'){
      for(const item of rep.list){
        const remap=row=>({...row,seq:swap(row.seq)});
        item.items=item.items.map(remap);
        if(item.layout)item.layout=item.layout.map(remap);
      }
      rep.controlSeq=swap(rep.controlSeq);rep.selectedSeq=swap(rep.selectedSeq);saveRepStorage();
    }
    batch.selected='#'+target;clearHover();applyCorrections();render();
    if(batch.layoutOK)notice('已交换摆放顺位 '+from+' 与 '+target+(groupMode?'，仅调整同图分组。':batchMatch()==='name'?'，仅调整本批顺位与名称。':'，名称和已保存重复已同步。'));
  };
  function commitBatch(views,index,frame,points=batch.points,{review=false}={}){
    const expected=review?0:expectedCount();
    views=views.map(v=>({...v,allPellets:v.allPellets||v.pellets}));
    const fusion=ep.fuse(views.map(v=>({...v,pellets:v.allPellets})),{peer:true,orderMode:$('epOrderMode').value||'row',expectedCount:expected});
    batch={...batch,views,index,points,frame,review,lostSupport:0,fallback:false,autoPruned:[],quarantined:[],
      baseFusion:fusion,alignment:null};
    applyCorrections();clearHover();
    if(groupMode)resetGroupSelection();
    const layout=!groupMode && rep.list[0]?.layout,before=batch.beforeAlignment;
    const warns=views.map((v,i)=>{
      const reason=v.calWarning||(!batch.registrations[i]?.accepted && batch.registrations[i]?.reason?.includes('色卡')?'色卡不一致':'');
      return reason?'图'+(i+1)+'（'+reason+'）':null;
    }).filter(Boolean);
    if(views.length && !batch.rows.length)notice(layout?'无法确认管位，请核对首组方向与布局。':'未检出沉淀，请检查光照或参考色校准区域。');
    else if(warns.length)notice('以下视图未纳入统计：'+warns.join('；'));
    if(layout && batch.rows.length && (layout.length!==batch.rows.length || before!==batch.rows.length)){
      notice([...(warns.length?['未纳入统计：'+warns.join('；')]:[]),
        '按首组管位匹配 '+batch.rows.length+'/'+layout.length+'，隔离额外点 '+(before-batch.rows.length)+' 个'].join('。'));
    }else if(expected>0 && batch.rows.length && !warns.length){
      const prunedN=batch.autoPruned?.length||0;
      const offViews=views.map((v,i)=>{
        if(!batch.registrations[i]?.accepted && views.length>1)return null;
        const d=v.pellets.length-expected;
        return d===0?null:'图'+(i+1)+(d>0?'多检'+d:'少'+(-d));
      }).filter(Boolean);
      if(batch.rows.length!==expected){
        const diff=batch.rows.length-expected;
        notice('预设 '+expected+' 管：当前融合 '+batch.rows.length+' 管（'+(diff>0?'多 '+diff+' 管':'少 '+(-diff)+' 管，请核对是否漏检')+'）'+(offViews.length?' · '+offViews.join('、'):'')+'。');
      }else if(prunedN){
        notice('已按预设 '+expected+' 管融合，并自动剔除 '+prunedN+' 个多余误检点（图中虚线珊瑚圈标出）。');
      }else if(offViews.length){
        notice('已按预设融齐 '+expected+' 管（'+offViews.join('、')+' 的单帧异常已忽略）。');
      }
    }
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
      const views=batch.views.slice(),refIndex=Math.max(0,batch.anchorIndex),refView=views[refIndex],template=refView?.points||batch.points;
      const hasCal=many && Object.keys(template).length>0;
      const refFrame=hasCal && views.length?(batch.index===refIndex && batch.frame?batch.frame:await frameOf(refView)):null;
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
          const raw=ep.detect(frame,{},false,expectedCount());
          let view={...raw,basePellets:raw.pellets.filter(p=>!p.gridRecovered),points:{}};
          if(hasCal && refFrame && views.length){
            const pts=ep.syncPatches(refFrame,{pellets:refView.basePellets||refView.pellets,calibration:refView.calibration},template,frame,{pellets:view.basePellets});
            try{
              const cal=detectSynced(frame,pts,template);
              const baseReg=ColonyFusion.register({colonies:refView.basePellets||refView.pellets},{colonies:view.basePellets});
              const calReg=ColonyFusion.register({colonies:refView.pellets},{colonies:cal.pellets});
              if(baseReg.accepted && !calReg.accepted)view={...view,calWarning:'色卡校准后配准失败，已保留原检出'};
              else{
                const drift=patchDriftWarning(refView.calibration,cal.calibration);
                view={...cal,basePellets:raw.pellets.filter(p=>!p.gridRecovered),points:pts,...(drift?{calWarning:drift}:{})};
              }
            }catch{
              view={...view,calWarning:'未自动找到色卡，已保留原图检出'};
            }
          }
          const encoded=await session.encode(frame);cacheFrame(encoded,frame);
          views.push({...view,raw:encoded});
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
  $('epView').onchange=()=>canEdit() && run(async()=>{
    const i=Number($('epView').value),frame=await frameOf(batch.views[i]);
    batch.index=i;batch.frame=frame;clearHover();render();
  });
  $('epRemove').onclick=()=>canEdit() && run(async()=>{
    const views=batch.views.filter((_,i)=>i!==batch.index);
    const frame=views.length?await frameOf(views[0]):null;
    batch.selected=null;commitBatch(views,0,frame,views[0]?.points||{});
  });

  function calibrate(points){
    return run(async()=>{
      if(many){
        const srcIdx=batch.index,srcView=batch.views[srcIdx],hasPts=Object.keys(points).length>0;
        const rawDet=ep.detect(batch.frame,{},false,expectedCount());
        const srcBase=srcView.basePellets||rawDet.pellets.filter(p=>!p.gridRecovered);
        const srcDet=ep.detect(batch.frame,points,false,expectedCount()),allPellets=srcDet.pellets;
        srcDet.pellets=applyPruned(srcDet.pellets,srcView.pruned);
        const updatedSrc={...srcDet,allPellets,basePellets:srcBase,points,pruned:srcView.pruned,kept:srcView.kept,raw:srcView.raw};
        if($('epRefSingle').checked && hasPts){
          const views=batch.views.map((v,i)=>i===srcIdx?updatedSrc:v);
          commitBatch(views,srcIdx,batch.frame,views[0]?.points||points);
          return;
        }
        const order=batch.views.map((_,i)=>i).filter(i=>i!==srcIdx);
        const views=new Array(batch.views.length);
        views[srcIdx]=updatedSrc;
        for(const i of order){
          const v=batch.views[i],frame=await frameOf(v);
          const baseDet=v.basePellets?{pellets:v.basePellets}:ep.detect(frame,{},false,expectedCount());
          const basePellets=baseDet.pellets.filter(p=>!p.gridRecovered);
          if(!hasPts){
            const plain=ep.detect(frame,{},false,expectedCount());
            views[i]={...plain,allPellets:plain.pellets,pellets:applyPruned(plain.pellets,v.pruned),basePellets,points:{},pruned:v.pruned,kept:v.kept,raw:v.raw};
            continue;
          }
          const pts=ep.syncPatches(batch.frame,{pellets:srcBase,calibration:srcDet.calibration},points,frame,{pellets:basePellets});
          try{
            const cal=detectSynced(frame,pts,points);
            const allPellets=cal.pellets;cal.pellets=applyPruned(cal.pellets,v.pruned);
            const p0Base=i===0?basePellets:(views[0].basePellets||views[0].pellets);
            const p0Cal=i===0?cal.pellets:views[0].pellets;
            const baseOk=i===0 || ColonyFusion.register({colonies:p0Base},{colonies:basePellets}).accepted;
            const calOk=i===0 || ColonyFusion.register({colonies:p0Cal},{colonies:cal.pellets}).accepted;
            if(baseOk && !calOk)views[i]={...ep.detect(frame,{}),allPellets:basePellets,pellets:applyPruned(basePellets,v.pruned),basePellets,points:{},pruned:v.pruned,kept:v.kept,raw:v.raw,calWarning:'校准后配准失败，请切到此图重选'};
            else{
              const drift=patchDriftWarning(srcDet.calibration,cal.calibration);
              views[i]={...cal,allPellets,basePellets,points:pts,pruned:v.pruned,kept:v.kept,raw:v.raw,...(drift?{calWarning:drift}:{})};
            }
          }catch{
            views[i]={...ep.detect(frame,{}),allPellets:basePellets,pellets:applyPruned(basePellets,v.pruned),basePellets,points:{},pruned:v.pruned,kept:v.kept,raw:v.raw,calWarning:'未自动找到色卡，请切到此图重选'};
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
      reference=reference===key?'':key;
      if(reference)batch.pruneMode=false;
      controls();
    };
  }
  $('epAutoRef').onclick=()=>{
    const frame=active().frame;
    if(busy || !frame)return;
    reference='';batch.pruneMode=false;
    const lock=many && batch.views[batch.anchorIndex];
    if(lock && Object.keys(lock.points||{}).length){
      if(batch.index===batch.anchorIndex)return calibrate(lock.points);
      const lockedBatch=batch;
      return frameOf(lock).then(src=>{
        if(!canEdit(lockedBatch) || batch.frame!==frame)return;
        const pts=ep.syncPatches(src,lock,lock.points,frame,current());
        if(Object.keys(pts).length!==Object.keys(lock.points).length){
          notice('未匹配原色卡，未更换材料。请手动核对或重置色卡。');return;
        }
        return calibrate(pts);
      }).catch(()=>notice('无法读取原色卡，请核对图片。'));
    }
    const found=ep.autoPatches(frame,current()?.pellets||[]);
    const pts={};
    for(const k of ['white','black','red'])if(found[k])pts[k]={x:found[k].x,y:found[k].y};
    const count=Object.keys(pts).length;
    if(!count){notice('未自动找到极差小的标准色卡，请手动点击白/黑/红色块。');controls();return;}
    return calibrate(pts).then(()=>{
      const missing=['white','black','red'].filter(k=>!pts[k]).map(k=>names[k]);
      if(missing.length)notice('已自动找到并应用 '+count+' 个极差最小色卡区域（未找到：'+missing.join('、')+'，可手动补选）。');
    });
  };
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
    const target=hitTarget(event);
    if(!target)return;
    if(batch.pruneMode)return togglePoint(target.point);
    const selected=target.row;
    if(batch.layoutBlocked){notice('当前批与已保存「'+rep.list[0]?.name+'」位置模板不匹配，请在右侧点「按名称跨批 / 独立分析本批」或「清空旧重复」。');return;}
    if(!selected){notice(target.text+'；请开启逐点纠偏或用下方列表恢复。');return;}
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
  $('epSaveRep').onclick=()=>{
    if(groupMode || !canEdit() || !validOutput())return;
    const ordered=batch.rows.slice().sort((a,b)=>a.seq-b.seq);
    const byName=batchMatch()==='name';
    if(!byName && rep.list.length && !rep.list[0].layout){
      notice('旧重复缺少坐标，请切为「按样品名称合并」或先导出并清空旧组。');return;
    }
    const layout=!byName?(rep.list[0]?.layout||ordered.map(({x,y,seq,gridRow,gridCol})=>({x,y,seq,gridRow,gridCol}))):null;
    if(!ordered.length)return;
    const view=batch.views[batch.anchorIndex];
    const referenceRgb=Object.fromEntries(Object.entries(view.calibration.patches)
      .map(([key,patch])=>[key,view.points?.[key]?.srcRgb||patch.rgb]));
    const baseline=rep.list[0]?.referenceRgb;
    const scaleWarning=baseline && [...new Set([...Object.keys(baseline),...Object.keys(referenceRgb)])]
      .some(k=>!baseline[k] || !referenceRgb[k] || !ep.sameMaterial(referenceRgb[k],baseline[k],k));
    if(byName){
      for(const old of rep.list){
        for(const row of old.items||[])if(!row.name)row.name=(typeof rep.labels?.[row.seq]==='string' && rep.labels[row.seq].trim())||'#'+row.seq;
      }
    }
    const name='重复 '+rep.nextNum++;
    const savedItems=ordered.map(p=>({seq:p.seq,...(byName?{name:labelOf(p.seq)||'#'+p.seq}:{}),gridRow:p.gridRow,gridCol:p.gridCol,score:p.score,spread:p.spread,views:p.views}));
    rep.list.push({
      id:'rep-'+Date.now()+'-'+rep.list.length,name,matchMode:byName?'name':'layout',
      ...(layout?{layout:layout.map(slot=>({...slot}))}:{}),referenceRgb,scaleWarning,orderMode:rep.list[0]?.orderMode||$('epOrderMode').value||'row',
      items:savedItems
    });
    if(rep.controlSeq===undefined){rep.controlSeq=ordered[0].seq;rep.controlName=labelOf(ordered[0].seq)||'#'+ordered[0].seq;}
    saveRepStorage();batch=batchState();clearHover();reference='';
    notice((scaleWarning?'本组校准与首组不同，请复核后比较。':'')+(byName?'已按样品名称保存「'+name+'」（'+ordered.length+' 管）。':'已按首组管位保存「'+name+'」（'+ordered.length+' 管），可继续点「选择图片」上传下一组重复。'));
    render();
  };
  $('epRepClear').onclick=()=>{
    if(!many || busy || groupMode || !rep.list.length || !window.confirm('清空所有已保存的重复组数据？请确认已导出重复 CSV。'))return;
    rep={list:[],controlSeq:undefined,controlName:null,matchMode:rep.matchMode||'layout',selectedSeq:null,labels:{},nextNum:1};
    saveRepStorage();
    if(batch.views.length)commitBatch(batch.views,batch.index,batch.frame);
    else render();
  };
  $('epRepCsv').onclick=()=>{
    if(!many || busy || (groupMode?!groupSummary || !validOutput():!rep.list.length))return;
    try{
      const csv=ep.replicateCsv(groupSummary||repSummary(),{metric:groupMode?'score':($('epRepMetric').value||'score')});
      save(new Blob([csv],{type:'text/csv;charset=utf-8'}),'csv','LycoScope-EP-replicates-');
    }catch(error){notice(error.message);}
  };
  $('epClear').onclick=()=>{
    if(!window.confirm('清空当前模式的图片和读数？请确认已导出。'))return;
    stop();reference='';notice('');
    if(many){batch=batchState();clearHover();}
    else{single=singleState();$('epId').value=single.queue.next();}
    render();
  };
  function save(blob,ext,prefix){
    const a=document.createElement('a'),url=URL.createObjectURL(blob);
    a.href=url;a.download=(prefix||'LycoScope-EP-'+(many?'batch-':'single-'))+Date.now()+'.'+ext;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  $('epCsv').onclick=()=>!busy && validOutput() && save(new Blob([ep.csv(rows(),many?tubeLabels():undefined)],{type:'text/csv;charset=utf-8'}),'csv');
  $('epShare').onclick=()=>validOutput() && run(async()=>{
    const blob=ep.bundle({rows:rows(),views:many?batch.views:undefined,
      registrations:many?batch.registrations:undefined,grouped:many?groupSummary:null,replicates:many&&!groupMode?rep.list:undefined,labels:many?tubeLabels():undefined,version:$('assetVersion').content});
    const result=await session.share(blob,navigator,save);
    set('epShareState',{download:'已请求下载 ZIP，可从下载目录转发到微信。',shared:'已交给系统分享。',cancelled:'已取消，记录仍保留在本页。'}[result]);
  });
})();
