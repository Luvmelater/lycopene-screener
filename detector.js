/* Pure RGBA analysis shared by the camera, photo viewer and Node tests. */
(function installDetector() {
  'use strict';
  const defaults = Object.freeze({ scene: 'auto', threshold: 10, minArea: 10, maxArea: 4000, circularity: 0.61 });
  const presets = Object.freeze({
    auto: defaults,
    pigment: {...defaults, scene: 'pigment', maxArea: 900},
    close: {...defaults, scene: 'close', minArea: 40, maxArea: 8000},
    dense: {...defaults, scene: 'dense', minArea: 6, maxArea: 500}
  });
  const redness = (r, g, b) => 100 * (r - (g + b) / 2) / (25 + (r + g + b) / 3);
  const redGreen = (r, g, b) => 100 * (r - g) / (25 + (r + g + b) / 3);
  const light = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

  // Median tiles tolerate small objects. Interpolating their centres avoids seams.
  function background(data, w, h, size = 48, color = true) {
    const cols = Math.ceil(w / size), rows = Math.ceil(h / size);
    const red = new Float32Array(cols * rows), lum = new Float32Array(cols * rows);
    const rg = new Float32Array(cols * rows);
    const tw = w / cols, th = h / rows;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const reds = [], redGreens = [], lights = [];
        for (let y = Math.floor(ty * th); y < (ty + 1) * th && y < h; y += 3) {
          for (let x = Math.floor(tx * tw); x < (tx + 1) * tw && x < w; x += 3) {
            const p = (y * w + x) * 4;
            if (color) reds.push(redness(data[p], data[p + 1], data[p + 2]));
            if (color) redGreens.push(redGreen(data[p], data[p + 1], data[p + 2]));
            lights.push(light(data[p], data[p + 1], data[p + 2]));
          }
        }
        if (color) red[ty * cols + tx] = median(reds);
        if (color) rg[ty * cols + tx] = median(redGreens);
        lum[ty * cols + tx] = median(lights);
      }
    }
    function axis(n, step, count) {
      return Array.from({ length: n }, (_, i) => {
        const pos = Math.min(count - 1, Math.max(0, (i + 0.5) / step - 0.5));
        return [Math.floor(pos), Math.min(count - 1, Math.floor(pos) + 1), pos % 1];
      });
    }
    return { cols, red, rg, lum, xs: axis(w, tw, cols), ys: axis(h, th, rows) };
  }

  // Separate pale neighbors only when their inscribed disks have distinct
  // peaks and a narrower neck. Long ridges (e.g. ruler lines) stay intact.
  function splitPale(mask, w, h, queue, flood, cfg) {
    const dist = new Uint16Array(mask.length);
    for (let i=w+1; i<mask.length-w-1; i++) {
      if (!mask[i] || i%w===0 || i%w===w-1) continue;
      dist[i]=Math.min(3+Math.min(dist[i-1],dist[i-w]), 4+Math.min(dist[i-w-1],dist[i-w+1]));
    }
    for (let i=mask.length-w-2; i>w; i--) {
      if (dist[i]) dist[i]=Math.min(dist[i],3+Math.min(dist[i+1],dist[i+w]),4+Math.min(dist[i+w-1],dist[i+w+1]));
    }
    const minPeak=Math.max(9,3*Math.sqrt(cfg.minArea/Math.PI)*0.8);
    for (let i=0; i<mask.length; i++) {
      const type=mask[i];
      if (type!==4 && type!==5) continue;
      const {count,edge}=flood(i,type,type+2);
      if (edge || count<2*cfg.minArea || count>8*cfg.maxArea) continue;
      const peaks=[];
      for (let j=0; j<count; j++) {
        const q=queue[j], r=dist[q];
        if (r<minPeak || r<dist[q-1] || r<dist[q+1] || r<dist[q-w] || r<dist[q+w]) continue;
        peaks.push({x:q%w, y:Math.floor(q/w), radius:r/3});
      }
      peaks.sort((a,b)=>b.radius-a.radius);
      const centers=[];
      for (const p of peaks) {
        if (centers.some(c=>{
          const d=Math.hypot(c.x-p.x,c.y-p.y);
          if (d<0.79*(p.radius+c.radius)) return true;
          if (d>p.radius+c.radius+2) return false;
          const t=p.radius/(p.radius+c.radius);
          return dist[Math.round(p.y+t*(c.y-p.y))*w+Math.round(p.x+t*(c.x-p.x))]>2.55*p.radius;
        })) continue;
        centers.push(p);
        if (centers.length>10) break;
      }
      if (centers.length<2 || centers.length>10) continue;
      for (let j=0; j<count; j++) {
        const q=queue[j], x=q%w, y=Math.floor(q/w);
        let best=Infinity, owner=0;
        for (let k=0; k<centers.length; k++) {
          const c=centers[k], d=((x-c.x)**2+(y-c.y)**2)/c.radius**2;
          if (d<best) { best=d; owner=k; }
        }
        mask[q]=type+2+owner*2;
      }
    }
  }

  // A second, polarity-aware pass covers low-chroma objects on neutral,
  // backlit agar and on dark benches. Keep it separate from pigment geometry.
  function addPale(data, w, h, cfg, colonies, mask, queue, flood) {
    const bg = background(data, w, h, cfg.scene==='close' ? 104 : cfg.scene==='dense' ? 48 : 80, false);
    const lum = new Uint8Array(w*h);
    mask.fill(0);
    for (let y=0; y<h; y++) {
      const [ty,by,fy] = bg.ys[y];
      for (let x=0; x<w; x++) {
        const i=y*w+x, p=i*4, r=data[p], g=data[p+1], b=data[p+2];
        const l=lum[i]=light(r,g,b);
        if (data[p+3]<240 || l<42 || l>226 || Math.max(r,g,b)-Math.min(r,g,b)>36) continue;
        const [lx,rx,fx]=bg.xs[x];
        const a=ty*bg.cols+lx, c=by*bg.cols+lx, k=rx-lx;
        const local=(1-fy)*((1-fx)*bg.lum[a]+fx*bg.lum[a+k])+fy*((1-fx)*bg.lum[c]+fx*bg.lum[c+k]);
        const d=l-local;
        if (local < 125 && d > cfg.threshold * (0.6 + local/70)) mask[i]=4;
        if (local > 130 && -d > cfg.threshold * 1.6 && l>local*0.59) mask[i]=5;
      }
    }
    splitPale(mask,w,h,queue,flood,cfg);
    const initial=colonies.length;
    for (let i=0; i<mask.length; i++) {
      const region=mask[i];
      if (region<6) continue;
      const type=region%2===0 ? 4 : 5;
      const {count:area,edge}=flood(i,region,3);
      if (edge || area<cfg.minArea || area>cfg.maxArea) {
        for (let j=0; j<area; j++) mask[queue[j]]=0;
        continue;
      }
      let sx=0, sy=0, xmin=w, xmax=0, ymin=h, ymax=0, perimeter=0;
      for (let j=0; j<area; j++) {
        const q=queue[j], x=q%w, y=Math.floor(q/w);
        sx+=x; sy+=y;
        xmin=Math.min(xmin,x); xmax=Math.max(xmax,x);
        ymin=Math.min(ymin,y); ymax=Math.max(ymax,y);
        perimeter+=(mask[q-1]!==3)+(mask[q+1]!==3)+(mask[q-w]!==3)+(mask[q+w]!==3);
      }
      for (let j=0; j<area; j++) mask[queue[j]]=0;
      const x=sx/area, y=sy/area, radius=Math.sqrt(area/Math.PI);
      let xx=0, xy=0, yy=0;
      const rs=[],gs=[],bs=[];
      for (let j=0; j<area; j++) {
        const q=queue[j], dx=q%w-x, dy=Math.floor(q/w)-y;
        xx+=dx*dx; xy+=dx*dy; yy+=dy*dy;
        if (dx*dx+dy*dy<=0.42*radius*radius) {
          rs.push(data[q*4]); gs.push(data[q*4+1]); bs.push(data[q*4+2]);
        }
      }
      const spread=Math.hypot(xx-yy,2*xy);
      const circularity=Math.min(Math.sqrt(Math.max(0,xx+yy-spread)/(xx+yy+spread)),
        4*Math.PI*area/(perimeter*Math.PI/4)**2);
      if (!Number.isFinite(circularity) || circularity<cfg.circularity || rs.length<area*0.31) continue;
      const rgb=[median(rs),median(gs),median(bs)], [r,g,b]=rgb;
      const center=light(r,g,b);
      // Require a consistent surround. Broad edges, rims and shadows often
      // have contrast on one side only, even when a chip looks circular.
      let support=0;
      const ringRG=[], surround=[];
      for (let a=0; a<16; a++) {
        const u=Math.round(x+1.55*radius*Math.cos(a*Math.PI/8));
        const v=Math.round(y+1.55*radius*Math.sin(a*Math.PI/8));
        if (u<0 || u>=w || v<0 || v>=h) continue;
        const q=v*w+u, diff=type===4 ? center-lum[q] : lum[q]-center;
        if (data[4*q+3]<240) continue;
        surround.push(lum[q]);
        if (diff>=cfg.threshold*(type===4 ? 1.1 : 1.8)) {
          support++;
          ringRG.push(data[q*4]-data[q*4+1]);
        }
      }
      if (support<10) continue;
      // A pair of unusually dark samples next to a pale fragment often
      // indicates lettering cutting across a larger bright object.
      const typical=median(surround);
      if (type===4 && surround[1]<typical*0.70) continue;
      const localRG=median(ringRG);
      if (type===5 && (center<90 || localRG>2 || r-g<localRG+3)) continue;
      if (type===4 && (b-g>12 || center<54)) continue;
      let overlap=false;
      for (let j=0; j<initial; j++) {
        const c=colonies[j];
        if (Math.hypot(c.x-x,c.y-y)<c.radius+radius) {overlap=true;break;}
      }
      if (overlap) continue;
      // A yellow cast raises R-G as well as G-B. Use central pixels for
      // this weak signal and avoid amplifying single counts in deep shade.
      const score=100*((r-g)-0.32*Math.max(-3,g-b)-0.22*localRG)/Math.max(140,center+35);
      colonies.push({x,y,area,radius,circularity,xmin,xmax,ymin,ymax,rgb,score});
    }
  }

  function detect({ data, width: w, height: h }, options = {}) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || data?.length !== 4 * w * h) {
      throw new TypeError('需要完整的 RGBA 图像');
    }
    const cfg = { ...defaults, ...options };
    const n = w * h, mask = new Uint8Array(n), delta = new Float32Array(n);
    const valid = new Uint8Array(n), bg = background(data, w, h);
    for (let y = 0; y < h; y++) {
      const [top, bottom, fy] = bg.ys[y];
      for (let x = 0; x < w; x++) {
        const i = y * w + x, p = i * 4, r = data[p], g = data[p+1], b = data[p+2];
        if (data[p+3] < 240) continue;
        const [left, right, fx] = bg.xs[x];
        const a = top * bg.cols + left, c = bottom * bg.cols + left;
        const k = right - left;
        const tl = (1 - fy) * (1 - fx), tr = (1 - fy) * fx;
        const bl = fy * (1 - fx), br = fy * fx;
        const localL = tl * bg.lum[a] + tr * bg.lum[a+k] + bl * bg.lum[c] + br * bg.lum[c+k];
        const localRed = tl * bg.red[a] + tr * bg.red[a+k] + bl * bg.red[c] + br * bg.red[c+k];
        const localRG = tl * bg.rg[a] + tr * bg.rg[a+k] + bl * bg.rg[c] + br * bg.rg[c+k];
        const l = light(r, g, b);
        // Bright, near-neutral specular pixels do not vote on colour or seed an object.
        if ((Math.min(r,g,b) > 223 || (l - localL > 24 && Math.max(r,g,b)-Math.min(r,g,b) < 19))) continue;
        // A low blue channel alone makes yellow agar look red. Require a
        // corresponding rise in red over green, both relative to the local agar.
        delta[i] = Math.min(redness(r, g, b) - localRed, (redGreen(r, g, b) - localRG) / 0.9);
        const contrast = (l - localL) * 100 / (40 + localL);
        // Pale agar needs a lower cutoff than strongly tinted agar. Deep shadows
        // must show proportionally more red pigment to qualify.
        const cutoff = cfg.threshold * (1 + 0.6 * Math.min(1, Math.max(0, localRed) / 35));
        const warm = r - g >= Math.max(9, 0.45 * (localL - l)) && r - g >= 0.65 * (g - b) && r - b >= 10;
        const brightPigment = (localRed>10 || r-g+3>=g-b) && contrast >= Math.max(16, cutoff) && r - g >= 12 && r - b >= 24;
        const pink = localRed<6 && l>100 && Math.abs(l-localL)<24 && r-g>=cfg.threshold &&
          r-b>=4 && g-b<0.45*(r-g) && delta[i]>=0.4*cfg.threshold;
        if ((warm && delta[i] >= cutoff) || brightPigment || pink) {
          mask[i] = 1;
          // Keep soft orange edges for geometry, but require core pigment
          // (or bright cream) somewhere inside the finished component.
          valid[i] = brightPigment || r - g + 3 >= g - b ? 2 : 1;
        }
      }
    }

    const queue = new Int32Array(n);
    // Visit each 4-connected component in a reusable queue; label zero regions first
    // so enclosed glare holes can count towards geometry while retaining valid[].
    function flood(start, from, to) {
      let count = 1, edge = false;
      queue[0] = start; mask[start] = to;
      for (let j = 0; j < count; j++) {
        const i = queue[j], x = i % w;
        if (x === 0 || x === w-1 || i < w || i >= n-w) edge = true;
        if (x > 0 && mask[i-1] === from) {mask[i-1] = to; queue[count++] = i-1;}
        if (x < w-1 && mask[i+1] === from) {mask[i+1] = to; queue[count++] = i+1;}
        if (i >= w && mask[i-w] === from) {mask[i-w] = to; queue[count++] = i-w;}
        if (i < n-w && mask[i+w] === from) {mask[i+w] = to; queue[count++] = i+w;}
      }
      return { count, edge };
    }
    for (let i = 0; i < n; i++) {
      if (mask[i] !== 0) continue;
      const { count, edge } = flood(i, 0, 2);
      if (!edge && count <= Math.min(240, cfg.maxArea / 2)) {
        for (let j = 0; j < count; j++) mask[queue[j]] = 1;
      }
    }
    const colonies = [], rejected = [];
    for (let i = 0; i < n; i++) {
      if (mask[i] !== 1) continue;
      const { count: area, edge } = flood(i, 1, 3);
      if (edge || area < cfg.minArea || area > cfg.maxArea) continue;
      let sx = 0, sy = 0, perimeter = 0, votes = 0, coreVotes = 0;
      let xmin = w, xmax = 0, ymin = h, ymax = 0;
      for (let j = 0; j < area; j++) {
        const q = queue[j], x = q % w, y = Math.floor(q / w);
        sx += x; sy += y;
        votes += valid[q] > 0;
        coreVotes += valid[q] === 2;
        xmin = Math.min(xmin,x); xmax = Math.max(xmax,x);
        ymin = Math.min(ymin,y); ymax = Math.max(ymax,y);
        perimeter += (mask[q-1] !== 3) + (mask[q+1] !== 3) + (mask[q-w] !== 3) + (mask[q+w] !== 3);
      }
      if (votes < area / 2 || coreVotes < votes / 5) continue;
      const x = sx / area, y = sy / area;
      let maxR2 = 0, xx = 0, xy = 0, yy = 0;
      for (let j = 0; j < area; j++) {
        const q = queue[j];
        const dx = q % w - x, dy = Math.floor(q / w) - y;
        xx += dx * dx; xy += dx * dy; yy += dy * dy;
        maxR2 = Math.max(maxR2, dx * dx + dy * dy);
      }
      // The second moments distinguish elongated pairs from round colonies with
      // jagged edges. Limit the influence of a single protruding boundary pixel.
      const spread = Math.hypot(xx - yy, 2 * xy);
      const majorMoment = xx + yy + spread;
      const axisRatio = majorMoment ? Math.sqrt(Math.max(0, xx + yy - spread) / majorMoment) : 1;
      const ellipseRadius = Math.sqrt(2 * majorMoment / area);
      const outerRadius = Math.min(Math.sqrt(maxR2) + 0.35, 1.04 * ellipseRadius + 0.25);
      // A roughly centered dish compresses round objects tangentially near
      // its rim. Only compensate well-filled, tangential ellipses. Never
      // clip to a guessed dish radius (the input may be a close crop).
      const dx=x-w/2, dy=y-h/2;
      const tangent = xx*dy*dy - 2*xy*dx*dy + yy*dx*dx;
      const radial = xx*dx*dx + 2*xy*dx*dy + yy*dy*dy;
      const rim = coreVotes >= votes * 0.6 && Math.hypot(dx/w,dy/h)>0.44 && tangent>1.65*radial &&
        area>0.96*Math.PI*ellipseRadius**2*axisRatio;
      const correction = rim ? 1.25 : 1;
      const circularity = Math.min(correction*axisRatio, 4*Math.PI*area / (perimeter*Math.PI/4)**2,
        correction * area / (Math.PI * outerRadius**2));
      const shape = { x, y, area, radius: Math.sqrt(area/Math.PI), circularity, xmin, xmax, ymin, ymax };
      if (circularity < cfg.circularity) { rejected.push(shape); continue; }
      const scores = [], rs = [], gs = [], bs = [];
      for (let j = 0; j < area; j++) {
        const q = queue[j];
        if (!valid[q]) continue;
        scores.push(delta[q]); rs.push(data[q*4]); gs.push(data[q*4+1]); bs.push(data[q*4+2]);
      }
      colonies.push({ ...shape, score: median(scores), rgb: [median(rs), median(gs), median(bs)] });
    }
    if (cfg.scene !== 'pigment') {
      addPale(data, w, h, cfg, colonies, mask, queue, flood);
      colonies.sort((a,b) => a.ymin - b.ymin || a.xmin - b.xmin);
    }
    // Spatial IDs are independent of redness rank within this frame.
    colonies.forEach((c, i) => { c.id = i+1; });
    colonies.sort((a,b) => b.score-a.score || a.id-b.id);
    colonies.forEach((c,i) => { c.rank = i+1; });
    return { colonies, rejected };
  }
  function workerSource() {
    return "(" + installDetector.toString() + ")();\nself.onmessage=({data})=>self.postMessage(ColonyDetector.detect(data.frame,data.config));";
  }
  const api = { detect, defaults, presets, redness, workerSource };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ColonyDetector = api;
})();
