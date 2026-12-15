// Same geometry and status vocabulary in the viewer, annotated PNG and CSV.
(() => {
  'use strict';
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const formatId = colony => 'C-' + String(colony.id).padStart(3, '0');
  const statusText = c => ({picked:'已挑取',excluded:'已排除'})[c.status] || '待复核';
  const significanceText = c => ({red:'显著偏红',white:'显著偏白',normal:'未显著'})[c.significance] || '样本不足';

  function csvText(colonies, width, height, stats, labels, photos) {
    if (!stats) {
      const detector=globalThis.ColonyDetector || require('./detector.js');
      stats=detector.plateStats(colonies);
    }
    const views=colonies[0]?.viewScores?.length;
    const names=Array.from({length:views},(_,i)=>labels?.[i]||'图'+(i+1));
    const groups=[...new Set(photos?.map(p=>p.round))].sort((a,b)=>a-b);
    const columns=groups.length?['总轮数','总帧数',...groups.flatMap(n=>['配准帧数','帧数','匹配帧数','红度中位数','红度极差'].map(k=>'第'+n+'轮'+k)),
      ...photos.map(p=>'第'+p.round+'轮帧'+p.sequence+'配准结果')]:[];
    const outcomes=photos?.map(({registration:r})=>r.primary?'主图':r.accepted?'匹配'+r.count+'颗':'跳过-'+r.reason);
    const summary=groups.map(n=>{
      const group=photos.filter(p=>p.round===n);
      return [group.filter(p=>p.registration.accepted).length,group.length];
    });
    function details(c){
      if(!columns.length)return [];
      return [groups.length,photos.length,...groups.flatMap((n,i)=>{
        const r=c.roundStats?.find(g=>g.round===n);
        if(r)return [...summary[i],r.matched,r.median,r.spread];
        if(n===1)return [...summary[i],c.views||1,c.score,c.spread||0];
        return [...summary[i],0,null,null];
      }),...outcomes];
    }
    const extra=(views?',匹配张数,所选张数,红度极差,'+['红度','排名'].flatMap(key=>names.map(n=>n+key)).join(','):'')+
      (columns.length?','+columns.join(','):'');
    const header = '排名,菌落编号,X_px,Y_px,面积_px2,圆度,校正红度,R,G,B,图宽_px,图高_px,状态,显著性,稳健z,双侧p,BH_q,整皿N,整皿中位数,MAD,稳健σ,尺度方法,显著偏红数,显著偏白数,边缘反光扣分,采样像素数'+extra;
    const records = colonies.map(c => [
      c.rank, formatId(c), c.x.toFixed(2), c.y.toFixed(2), c.area,
      c.circularity.toFixed(4), c.score.toFixed(3), ...c.rgb, width, height, statusText(c),
      significanceText(c), c.z, c.p, c.q, stats.n, stats.median, stats.mad, stats.sigma,
      stats.method, stats.red, stats.white, c.penalty||0, c.sampling?.pixels.length,
      ...(views?[c.views,views,c.spread,...c.viewScores,...c.viewRanks]:[]),...details(c)
    ].join(','));
    return '\uFEFF' + [header, ...records].join('\r\n');
  }

  // Connect the exposed pixel edges into closed paths. Continuous paths keep
  // the dash pattern intact around corners, disconnected islands and holes.
  function pixelOutline(context, pixels, width, x, y, scale) {
    const inside=new Set(pixels), edges=new Map(), stride=width+1;
    function edge(a,b) {
      if (!edges.has(a)) edges.set(a,[]);
      edges.get(a).push(b);
    }
    for (const i of pixels) {
      const col=i%width, a=i+Math.floor(i/width);
      if (!inside.has(i-width)) edge(a,a+1);
      if (col===width-1 || !inside.has(i+1)) edge(a+1,a+1+stride);
      if (!inside.has(i+width)) edge(a+1+stride,a+stride);
      if (!col || !inside.has(i-1)) edge(a+stride,a);
    }
    context.beginPath();
    for (const [start,links] of edges) {
      while (links.length) {
        let p=start;
        context.moveTo(x+(p%stride)*scale,y+Math.floor(p/stride)*scale);
        do {
          p=edges.get(p).pop();
          context.lineTo(x+(p%stride)*scale,y+Math.floor(p/stride)*scale);
        } while (p!==start);
        context.closePath();
      }
    }
  }

  function drawLoupe(ctx, image, c) {
    const {width,height}=ctx.canvas;
    ctx.clearRect(0,0,width,height);
    if (!c) return;
    // Detector coordinates label pixel centers. Canvas source rectangles
    // start at pixel corners, including for fractional component centroids.
    const cx=c.x+0.5, cy=c.y+0.5;
    const extent=Math.max(c.radius,cx-c.xmin,c.xmax+1-cx,cy-c.ymin,c.ymax+1-cy);
    const side=Math.min(width,height), unit=side/110;
    const scale=side/Math.max(8,3.5*extent);
    const x=width/2-cx*scale,y=height/2-cy*scale;
    ctx.save();
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(image,cx-width/(2*scale),cy-height/(2*scale),width/scale,height/scale,0,0,width,height);
    ctx.lineJoin='round';
    const stroke=(color,weight)=>{
      ctx.strokeStyle=color;
      ctx.lineWidth=unit*weight;
      ctx.stroke();
    };
    const {footprint,pixels}=c.sampling;
    ctx.beginPath();
    ctx.arc(width/2,height/2,c.radius*scale,0,Math.PI*2);
    stroke('#112739',3.2);
    stroke('#45efff',1.7);
    if (footprint) {
      pixelOutline(ctx,footprint,image.width,x,y,scale);
      stroke('#112739',3);
      stroke('#45efff',1.6);
    }
    pixelOutline(ctx,pixels,image.width,x,y,scale);
    ctx.setLineDash([4*unit,3*unit]);
    stroke('#352603',3.3);
    stroke('#ffdf49',2);
    ctx.restore();
  }

  // Only match unambiguous positions within the same still. IDs change after
  // reanalysis. A filtered-out mark stays in the ledger until its spot returns.
  const matchesMark=(mark,c)=>Math.hypot(c.x-mark.x,c.y-mark.y)<=Math.max(2,0.6*Math.min(mark.radius,c.radius));
  function restoreMarks(colonies, marks) {
    for (const c of colonies) delete c.status;
    const hits=new Map();
    for (const mark of marks) {
      const candidates=colonies.filter(c=>matchesMark(mark,c));
      if (candidates.length===1) {
        const c=candidates[0];
        hits.set(c,hits.has(c)?null:mark.status);
      }
    }
    let matched=0;
    for (const [c,status] of hits) {
      if (!status) continue;
      c.status=status;
      matched++;
    }
    return marks.length-matched;
  }

  function annotate(context, colonies, selectedId, scale = 1, mode = 'all', bounds = context.canvas) {
    const {width, height} = bounds;
    const boxes = [];
    const visible=mode==='top' ? colonies.filter(c=>c.rank<=10 || c.id===selectedId || c.status) : colonies;
    // In a dense overview keep collision checks bounded to the important
    // markers. Hundreds of tiny, unnumbered points leave no fully empty slot.
    const dense=visible.length>150;
    const obstacles=dense?visible.filter(p=>p.rank<=10 || p.id===selectedId):visible;
    // Prioritize legibility over painting every object in the overview.
    for (let i = visible.length - 1; i >= 0; i--) {
      const c = visible[i], selected = c.id===selectedId;
      const top = c.rank<=3, picked=c.status==='picked', excluded=c.status==='excluded';
      const numbered = mode==='all' || ((mode==='top' || mode==='overview') && (c.rank<=10 || selected));
      const color = picked ? '#59f1b4' : excluded ? '#e2e6ee' : top ? '#ffac61' : '#8cdaff';
      const signal=c.significance==='red'?'#ff4775':c.significance==='white'?'#f6faff':null;
      const radius = c.radius + 1.8*scale;
      const ring = (r,stroke,weight) => {
        context.strokeStyle=stroke;
        context.lineWidth=weight*scale;
        context.beginPath();
        context.arc(c.x,c.y,r,0,Math.PI*2);
        context.stroke();
      };
      if (signal) {
        const outer=radius+(selected?7:3.5)*scale;
        ring(outer,'#281d45',4.6);
        ring(outer,signal,2.5);
        if (c.significance==='white') ring(outer-1.5*scale,'#8661ff',1.5);
      }
      if (!numbered && !selected && !c.status && !signal) {
        ring(1.35*scale,'#152639',3.3);
        ring(1.15*scale,color,2.3);
        continue;
      }
      ring(radius,'#142031',3);
      ring(radius,color,1.65);
      if (selected) {
        ring(radius+3.5*scale,'#142031',2.6);
        context.save();
        context.setLineDash([4*scale,3*scale]);
        ring(radius+3.5*scale,'#ffffff',1.7);
        context.restore();
      }
      if (!numbered && !c.status) continue;
      const mark = picked ? '✓' : excluded ? '×' : '';
      const label = mark + (numbered ? String(c.rank) : '');
      const bw = Math.min(width,(label.length*7+8)*scale);
      const bh = Math.min(height,16*scale);
      // Keep the overview labels off nearby centers and badges. Bound the
      // search cost when displaying hundreds of ranks during a pinch.
      let bx,by,best=Infinity;
      for (const [dx,dy] of [[1,-1],[-1,-1],[1,1],[-1,1]]) {
        const x=clamp(c.x+dx*radius*0.7-(dx<0?bw:0),0,width-bw);
        const y=clamp(c.y+dy*radius*0.7-(dy<0?bh:0),0,height-bh);
        if(dense && (mode==='all' || !numbered)){bx=x;by=y;break;}
        let loss=0;
        for(const b of boxes){
          if(x<b.bx+b.bw && x+bw>b.bx && y<b.by+b.bh && y+bh>b.by)loss+=100;
        }
        for(const p of obstacles){
          if(p===c)continue;
          const r=p.radius+(p.id===selectedId?6:2)*scale;
          if(p.x+r>x && p.x-r<x+bw && p.y+r>y && p.y-r<y+bh)loss+=p.rank<=10?10:1;
        }
        if(loss<best){bx=x;by=y;best=loss;}
        if(!loss)break;
      }
      context.fillStyle = c.status || top ? color : '#183957';
      context.fillRect(bx, by, bw, bh);
      context.fillStyle = c.status || top ? '#142031' : '#ffffff';
      context.font = 'bold ' + (11*scale) + 'px system-ui,sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(label, bx + bw / 2, by + bh * 0.52);
      boxes.push({bx,by,bw,bh,colony:c});
    }
    return boxes.reverse();
  }

  function findAt(x, y, colonies, boxes, margin) {
    const badge = boxes.find(b => x >= b.bx && x <= b.bx + b.bw && y >= b.by && y <= b.by + b.bh);
    if (badge) return badge.colony;
    let nearest = null;
    let distance = Infinity;
    for (const c of colonies) {
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < distance && d <= c.radius + margin) {
        nearest = c;
        distance = d;
      }
    }
    return nearest;
  }

  const api = {formatId,statusText,significanceText,csvText,drawLoupe,restoreMarks,matchesMark,annotate,findAt};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ColonyResults = api;
})();
