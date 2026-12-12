// Same geometry and status vocabulary in the viewer, annotated PNG and CSV.
(() => {
  'use strict';
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const formatId = colony => 'C-' + String(colony.id).padStart(3, '0');
  const statusText = c => ({picked:'已挑取',excluded:'已排除'})[c.status] || '待复核';

  function csvText(colonies, width, height) {
    const header = '排名,菌落编号,X_px,Y_px,面积_px2,圆度,校正红度,R,G,B,图宽_px,图高_px,状态';
    const records = colonies.map(c => [
      c.rank, formatId(c), c.x.toFixed(2), c.y.toFixed(2), c.area,
      c.circularity.toFixed(4), c.score.toFixed(3), ...c.rgb, width, height, statusText(c)
    ].join(','));
    return '\uFEFF' + [header, ...records].join('\r\n');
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
    // Prioritize legibility over painting every object in the overview.
    for (let i = visible.length - 1; i >= 0; i--) {
      const c = visible[i], selected = c.id===selectedId;
      const top = c.rank<=3, picked=c.status==='picked', excluded=c.status==='excluded';
      const numbered = mode==='all' || ((mode==='top' || mode==='overview') && (c.rank<=10 || selected));
      const color = picked ? '#59f1b4' : excluded ? '#e2e6ee' : top ? '#ffac61' : '#8cdaff';
      const radius = c.radius + 1.8*scale;
      const ring = (r,stroke,weight) => {
        context.strokeStyle=stroke;
        context.lineWidth=weight*scale;
        context.beginPath();
        context.arc(c.x,c.y,r,0,Math.PI*2);
        context.stroke();
      };
      if (!numbered && !selected && !c.status) {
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
      let bx,by;
      for (const [dx,dy] of [[1,-1],[-1,-1],[1,1],[-1,1]]) {
        const x=clamp(c.x+dx*radius*0.7-(dx<0?bw:0),0,width-bw);
        const y=clamp(c.y+dy*radius*0.7-(dy<0?bh:0),0,height-bh);
        if (bx===undefined) { bx=x; by=y; }
        if (visible.length>150) break;
        if (boxes.some(b=>x<b.bx+b.bw && x+bw>b.bx && y<b.by+b.bh && y+bh>b.by)) continue;
        if (visible.some(p=>p.x+p.radius>x && p.x-p.radius<x+bw && p.y+p.radius>y && p.y-p.radius<y+bh && p!==c)) continue;
        bx=x; by=y;
        break;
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

  const api = {formatId,statusText,csvText,restoreMarks,matchesMark,annotate,findAt};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ColonyResults = api;
})();
