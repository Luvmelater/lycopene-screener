/* Pure RGBA analysis shared by the camera, photo viewer and Node tests. */
(function installDetector() {
  'use strict';
  const defaults = Object.freeze({ scene: 'auto', threshold: 10, minArea: 10, maxArea: 4000, circularity: 0.61 });
  const presets = Object.freeze({
    auto: defaults,
    field: {...defaults, scene: 'field', threshold: 8, minArea: 5, maxArea: 1200},
    pigment: {...defaults, scene: 'pigment', maxArea: 900},
    close: {...defaults, scene: 'close', minArea: 40, maxArea: 8000},
    dense: {...defaults, scene: 'dense', minArea: 6, maxArea: 500}
  });
  const redness = (r, g, b) => 100 * (r - (g + b) / 2) / (25 + (r + g + b) / 3);
  const redGreen = (r, g, b) => 100 * (r - g) / (25 + (r + g + b) / 3);
  const light = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

  // Unlike the pixel estimator above, interpolate the two middle plate scores.
  function quantile(sorted, fraction) {
    const t=(sorted.length-1)*fraction, i=Math.floor(t);
    return sorted[i]+(sorted[Math.ceil(t)]-sorted[i])*(t-i);
  }

  // Two-sided standard normal tail via erfc(|z|/sqrt(2)). Evaluate the
  // small tail directly to avoid cancellation for high-contrast outliers.
  function normalP(z) {
    const x=Math.abs(z)/Math.SQRT2, t=1/(1+0.5*x);
    const poly=t*(1.00002368+t*(0.37409196+t*(0.09678418+t*(-0.18628806+
      t*(0.27886807+t*(-1.13520398+t*(1.48851587+t*(-0.82215223+t*0.17087277))))))));
    return Math.min(1,t*Math.exp(-x*x-1.26551223+poly));
  }

  const screening=Object.freeze({minN:10, minZ:2.5, minGap:2});
  function plateStats(colonies) {
    const valid=colonies.filter(c=>Number.isFinite(c.score)), n=valid.length;
    const stats={n,median:null,mad:null,sigma:null,method:'none',red:0,white:0};
    for (const c of colonies) Object.assign(c,{z:null,p:null,q:null,significance:'insufficient'});
    if (!n) return stats;
    const scores=valid.map(c=>c.score).sort((a,b)=>a-b);
    const center=stats.median=quantile(scores,0.5);
    const mad=stats.mad=quantile(scores.map(v=>Math.abs(v-center)).sort((a,b)=>a-b),0.5);
    let sigma=1.4826*mad;
    stats.method='MAD';
    if (!sigma) {
      sigma=(quantile(scores,0.75)-quantile(scores,0.25))/1.349;
      stats.method='IQR';
    }
    // Quantized or nearly identical scores must not magnify tiny differences.
    if (sigma<0.5) {sigma=0.5; stats.method='floor';}
    stats.sigma=sigma;
    if (n<screening.minN) return stats;
    for (const c of valid) {
      const gap=c.score-center;
      c.z=gap/sigma;
      c.p=normalP(c.z);
      c.significance='normal';
      if (Math.abs(c.z)<screening.minZ || Math.abs(gap)<screening.minGap) continue;
      // A rim/glare deduction alone is not evidence of pale color.
      if (gap<0 && gap+(c.penalty||0)>-sigma) continue;
      c.significance=gap>0?'red':'white';
      stats[c.significance]++;
    }
    // Benjamini-Hochberg over both tails together, independent of the
    // exploratory labels, ranking, review marks and current list filters.
    valid.sort((a,b)=>a.p-b.p);
    let q=1;
    for (let i=n-1;i>=0;i--) {
      q=Math.min(q,valid[i].p*(n/(i+1)));
      valid[i].q=q;
    }
    return stats;
  }

  // In-place upper median for unsorted tile samples. Some other callers
  // explicitly need the sorted tails, so keep their sorting median separate.
  function selectMiddle(values) {
    let lo=0,hi=values.length-1;
    const mid=values.length>>1;
    while(lo<hi){
      let i=lo,j=hi;
      const pivot=values[(lo+hi)>>1];
      while(i<=j){
        while(values[i]<pivot)i++;
        while(values[j]>pivot)j--;
        if(i<=j){const t=values[i];values[i++]=values[j];values[j--]=t;}
      }
      if(mid<=j)hi=j;
      else if(mid>=i)lo=i;
      else break;
    }
    return values[mid];
  }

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
        if (color) red[ty * cols + tx] = selectMiddle(reds);
        if (color) rg[ty * cols + tx] = selectMiddle(redGreens);
        lum[ty * cols + tx] = selectMiddle(lights);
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
        if (data[p+3]<240 || l<42 || l>226) continue;
        const warm=r-g>=6 && r-g<=24 && r-b>=8 && r-b<=56 && g-b<=1.8*(r-g);
        if (!warm && Math.max(r,g,b)-Math.min(r,g,b)>36) continue;
        const col=bg.xs[x], lx=col[0], rx=col[1], fx=col[2];
        const a=ty*bg.cols+lx, c=by*bg.cols+lx, k=rx-lx;
        const local=(1-fy)*((1-fx)*bg.lum[a]+fx*bg.lum[a+k])+fy*((1-fx)*bg.lum[c]+fx*bg.lum[c+k]);
        const d=l-local;
        // Crops without a visible rim can also have warm cores on either
        // side of a shadow. Overlap the neutral gates around mid-gray.
        if ((local<=130 && d>cfg.threshold*(0.6+local/70)) ||
            (warm && local>=110 && d>cfg.threshold*1.2)) mask[i]=4;
        if ((local>=125 || (warm && local>=110)) && -d>cfg.threshold*1.6 && l>local*0.59) mask[i]=5;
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
      const rs=[],gs=[],bs=[],core=[];
      const coreR2=0.42*radius*radius;
      for (let j=0; j<area; j++) {
        const q=queue[j], dx=q%w-x, dy=Math.floor(q/w)-y;
        xx+=dx*dx; xy+=dx*dy; yy+=dy*dy;
        if (dx*dx+dy*dy<=coreR2) {
          if (!cfg.compact) core.push(q);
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
      if (type===5 && (center<90 || r-g<localRG+3 || (localRG>2 && r-g<localRG+8))) continue;
      if (type===4 && typical>130 && r-g<localRG+4) continue;
      if (type===4 && (b-g>12 || center<54)) continue;
      let overlap=false;
      for (let j=0; j<initial; j++) {
        const c=colonies[j];
        if ((c.x-x)**2+(c.y-y)**2<(c.radius+radius)**2) {overlap=true;break;}
      }
      if (overlap) continue;
      // A yellow cast raises R-G as well as G-B. Use central pixels for
      // this weak signal and avoid amplifying single counts in deep shade.
      const score=100*((r-g)-0.32*Math.max(-3,g-b)-0.22*localRG)/Math.max(140,center+35);
      const sampling=cfg.compact?undefined:{kind:'pale',coreRadius:Math.sqrt(coreR2),pixels:Int32Array.from(core),
        footprint:queue.slice(0,area)};
      colonies.push({x,y,area,radius,circularity,xmin,xmax,ymin,ymax,rgb,score,sampling});
    }
  }

  // Find a warm translucent dish on a cooler surround. Fit the outside
  // envelope so shadows, reflections and holes in the agar have little weight.
  function findDish(frame) {
    const fit=fitDish(frame,1,1);
    if (fit) return fit;
    // A cool cast can turn the agar neutral or blue. Only retry on a cooler
    // surround. The same ellipse, fill and pigment gates must still pass.
    const {data,width:w,height:h}=frame;
    const center=[],outer=[],step=Math.max(1,Math.round(Math.max(w,h)/96));
    for (let y=0;y<h;y+=step) for (let x=0;x<w;x+=step) {
      const p=4*(y*w+x),g=data[p+1];
      if (data[p+3]<240 || g<60 || g>235) continue;
      const r=Math.hypot(x-w/2,y-h/2)/Math.min(w,h);
      if (r<0.18) center.push([data[p]/g,data[p+2]/g,x-w/2,y-h/2]);
      if (r>0.61) outer.push((data[p]-data[p+2])/g);
    }
    if (center.length<32 || outer.length<32) return null;
    const red=median(center.map(v=>v[0])),blue=median(center.map(v=>v[1]));
    const separation=red-blue-median(outer);
    // Near-neutral agar can fall below the warm pixel threshold while its
    // rim is still continuous. Prefer that rim to a gain-expanded mask
    // that may include the clear lid. Require an almost complete ellipse
    // and independent evidence of dark spots inside it, even at preview size.
    if (separation>=.05 && separation<.10 && Math.abs(red-1)<.04 && Math.abs(red-blue)<.04) {
      const rim=fitDish(frame,1,1,null,.18,120);
      if (rim && darkField(frame,rim)>0) return rim;
    }
    if (red<0.8 || red>1.15 || blue<0.85 || blue>1.2 || separation<0.08) return null;
    if (red<1 && separation>.13 && red-blue>-.08) {
      // A blue light box can break the warm mask across half the dish.
      // Confirm a filled ellipse after white balance, then prefer the
      // concentric uncorrected inner rim over the clear outer lid.
      const balanced=fitDish(frame,1.035/red,.923/blue);
      if(balanced){
        const rim=fitDish(frame,1,1,null,.13);
        if(rim && Math.hypot(rim.x-balanced.x,rim.y-balanced.y)<.09*balanced.major &&
           Math.abs(rim.major/balanced.major-1)<.12 && Math.abs(rim.minor/balanced.minor-1)<.12){
          return {...rim,redGain:balanced.redGain,blueGain:balanced.blueGain};
        }
        return balanced;
      }
    }
    if (red-blue<=0.04) {
      const neutral=fitDish(frame,1.02/red,0.96/blue);
      if (neutral) return neutral;
    }
    // A strong spatial cast can break the contour even after a global
    // correction. Estimate bounded slopes from opposite central strips.
    if (red-blue>0.04 && separation<0.20) return null;
    function slope(channel,axis) {
      const span=Math.min(w,h),limit=0.25/span;
      const halves=[-1,1].map(sign=>center.filter(p=>p[axis]*sign>0.06*span));
      if (halves.some(a=>a.length<10)) return 0;
      const diff=k=>median(halves[1].map(p=>p[k]))-median(halves[0].map(p=>p[k]));
      return Math.min(limit,Math.max(-limit,diff(channel)/diff(axis)));
    }
    return fitDish(frame,1.02/red,0.96/blue,
      [slope(0,2)/red,slope(0,3)/red,slope(1,2)/blue,slope(1,3)/blue]);
  }

  function gainAt(gain,slopes,k,x,y) {
    return slopes ? gain/Math.max(0.75,Math.min(1.25,1+x*slopes[k]+y*slopes[k+1])) : gain;
  }

  function fitDish({data,width:w,height:h},redGain,blueGain,slopes=null,minFill=.65,minEdges=90) {
    if (Math.min(w,h)<100) return null;
    const step=Math.max(1,Math.round(Math.max(w,h)/240));
    const cols=Math.floor(w/step), rows=Math.floor(h/step), n=cols*rows;
    const warm=new Uint8Array(n), mask=new Uint8Array(n);
    const pixel=i=>4*(Math.floor(step/2)*(w+1)+step*(i%cols+w*Math.floor(i/cols)));
    for (let i=0;i<n;i++) {
      const p=pixel(i), x=(p/4)%w-w/2,y=Math.floor(p/4/w)-h/2;
      const r=data[p]*gainAt(redGain,slopes,0,x,y),g=data[p+1],b=data[p+2]*gainAt(blueGain,slopes,2,x,y);
      warm[i]=data[p+3]>239 && g>55 && r>=g-2 && r-b>=5;
    }
    for (let y=1;y<rows-1;y++) for (let x=1;x<cols-1;x++) {
      const i=y*cols+x;
      let sum=0;
      for (let j=i-cols;j<=i+cols;j+=cols) sum+=warm[j-1]+warm[j]+warm[j+1];
      mask[i]=sum>=5;
    }
    let points=[];
    for (let i=0;i<n;i++) {
      if (!mask[i]) continue;
      const part=[i];
      mask[i]=0;
      for (let j=0;j<part.length;j++) {
        const q=part[j];
        for (const k of [q-1,q+1,q-cols,q+cols]) if (mask[k]) {mask[k]=0;part.push(k);}
      }
      if (part.length>points.length) points=part;
    }
    if (points.length<n*0.035 || points.length>n*0.86) return null;
    let cx=0,cy=0,strong=0;
    for (const i of points) {
      cx+=i%cols; cy+=Math.floor(i/cols);
      const p=pixel(i);
      // The warm mask deliberately adds red to join cool regions of agar.
      // Discount warm lighting, but never count the added red as pigment.
      // Otherwise P3 to sRGB conversion can veto a complete ellipse.
      const gain=gainAt(redGain,slopes,0,(p/4)%w-w/2,Math.floor(p/4/w)-h/2);
      if (data[p]*Math.min(1,gain)-data[p+1]>28) strong++;
    }
    cx/=points.length; cy/=points.length;
    const bins=new Array(128);
    for (const i of points) {
      const x=i%cols-cx, y=Math.floor(i/cols)-cy, r=x*x+y*y;
      const k=Math.floor(Math.atan2(y,x)*64/Math.PI+64)%128;
      if (!bins[k] || bins[k].r<r) bins[k]={x,y,r};
    }
    // Least squares fit of ax² + 2bxy + cy² + dx + ey = 1. Trim
    // inconsistent arcs (occlusion or a clipped frame) before the final fit.
    let edge=bins.filter(Boolean), fit;
    for (const tolerance of [0.2,0.09,0.055]) {
      if (edge.length<76) return null;
      const m=Array.from({length:5},()=>new Float64Array(6));
      for (const {x,y} of edge) {
        const v=[x*x,2*x*y,y*y,x,y,1];
        for (let j=0;j<5;j++) for (let k=0;k<6;k++) m[j][k]+=v[j]*v[k];
      }
      for (let j=0;j<5;j++) {
        const pivot=m[j][j];
        if (pivot<1e-6) return null;
        for (let k=j;k<6;k++) m[j][k]/=pivot;
        for (let l=0;l<5;l++) if (l!==j) {
          const f=m[l][j];
          for (let k=j;k<6;k++) m[l][k]-=f*m[j][k];
        }
      }
      const [a,b,c,d,e]=m.map(row=>row[5]), det=a*c-b*b;
      if (det<=0 || a<=0) return null;
      const u=(b*e-c*d)/(2*det), v=(b*d-a*e)/(2*det);
      const scale=1-(d*u+e*v)/2, spread=Math.hypot(a-c,2*b);
      const major=Math.sqrt(2*scale/(a+c-spread)), minor=Math.sqrt(2*scale/(a+c+spread));
      const unit=scale*step*step;
      fit={x:(cx+u+0.5)*step,y:(cy+v+0.5)*step,major:major*step,minor:minor*step,a:a/unit,b:b/unit,c:c/unit};
      edge=bins.filter(p=>p && Math.abs(Math.sqrt((a*(p.x-u)**2+2*b*(p.x-u)*(p.y-v)+c*(p.y-v)**2)/scale)-1)<tolerance);
    }
    const fill=points.length*step**2/(Math.PI*fit.major*fit.minor);
    // A crop or predominantly saturated pigment calls for component analysis.
    if (edge.length<minEdges || fit.minor<0.55*fit.major || fill<minFill || fill>1.14 || strong>0.01*points.length) return null;
    return {...fit,redGain,blueGain,slopes};
  }

  // 80% log(R/G) + 20% log(R/B) cancels common exposure. Subtracting
  // the same statistic on agar also cancels multiplicative channel gains.
  function fieldRedness(data,w,h,x,y,radius,core) {
    function chroma(i) {
      const p=4*i, g=Math.max(1,data[p+1]);
      return 100*Math.log(Math.max(1,data[p])/g)+20*Math.log(g/Math.max(1,data[p+2]));
    }
    let sum=0,weight=0;
    for (const i of core) {
      const d2=(i%w-x)**2+(Math.floor(i/w)-y)**2;
      const a=1-0.35*d2/(0.4*radius*radius);
      sum+=a*chroma(i);
      weight+=a;
    }
    // Diametrically opposed samples cancel a linear gradient. Trim pair
    // outliers from nearby spots, lettering and highlights at multiple radii.
    const ring=[];
    const g=data[4*(y*w+x)+1];
    for (let j=0;j<24;j++) {
      const u=Math.cos(j*Math.PI/24),v=Math.sin(j*Math.PI/24);
      for (const scale of [2.25,2.55,2.85]) {
        const dx=Math.round(u*radius*scale),dy=Math.round(v*radius*scale);
        if (Math.abs(dx)>Math.min(x,w-1-x) || Math.abs(dy)>Math.min(y,h-1-y)) continue;
        const a=y*w+x,off=dy*w+dx;
        if (data[4*(a-off)+3]<240 || data[4*(a+off)+3]<240) continue;
        const lo=data[4*(a-off)+1],hi=data[4*(a+off)+1];
        if (Math.min(lo,hi)<0.65*g || Math.max(lo,hi)>1.6*g || Math.max(lo,hi)>242) continue;
        ring.push((chroma(a-off)+chroma(a+off))/2);
      }
    }
    if (!ring.length) return {score:0,backgroundWeight:0};
    ring.sort((a,b)=>a-b);
    const trim=Math.floor(ring.length*0.15);
    let bg=0;
    for (let i=trim;i<ring.length-trim;i++) bg+=ring[i];
    const iqr=ring[Math.floor(ring.length*0.75)]-ring[Math.floor(ring.length*0.25)];
    const backgroundWeight=Math.min(ring.length/36,3/Math.max(3,iqr));
    return {score:sum/weight-bg/(ring.length-2*trim),backgroundWeight};
  }

  // The darker tail of a local residual histogram distinguishes transmitted
  // light from reflections or a mixed bench background. Sample only the interior.
  function darkField({data,width:w,height:h},dish) {
    const r=Math.max(2,Math.round(.035*dish.minor)),step=Math.max(2,Math.round(dish.minor/80));
    const residual=[];
    for(let y=r;y<h-r;y+=step)for(let x=r;x<w-r;x+=step){
      const u=x-dish.x,v=y-dish.y;
      if(dish.a*u*u+2*dish.b*u*v+dish.c*v*v>.72**2)continue;
      const p=4*(y*w+x)+1,dx=4*r,dy=dx*w;
      residual.push((data[p-dx]+data[p+dx]+data[p-dy]+data[p+dy])/4-data[p]);
    }
    if(residual.length<100)return 0;
    residual.sort((a,b)=>a-b);
    const tail=quantile(residual,.98);
    return tail>Math.max(8,-1.65*quantile(residual,.02)) ? tail : 0;
  }

  // Use a broad annulus to estimate local transmission. Strong contrast
  // favours its bright side to avoid dark neighbours, ink and the rim.
  function transmission(data,w,h,x,y,radius,core,size,moderate=false) {
    const ring=[],g=[];
    for(let j=0;j<40;j++){
      const u=Math.cos(j*Math.PI/20),v=Math.sin(j*Math.PI/20);
      for(const a of [1.65,2.15,2.65,3.2]){
        const d=Math.max(radius,size*.009)*a;
        const xx=x+Math.round(u*d),yy=y+Math.round(v*d);
        if(xx<0||yy<0||xx>=w||yy>=h)continue;
        const p=4*(yy*w+xx);
        if(data[p+3]<240||data[p+1]>246)continue;
        ring.push(p);g.push(data[p+1]);
      }
    }
    if(g.length<32)return null;
    g.sort((a,b)=>a-b);
    // On low-contrast images a bright-only reference is biased by glare.
    // Trim both tails, allowing more of the local background to contribute.
    const target=quantile(g,.72);
    const lo=moderate?quantile(g,.15):target-Math.max(4,target*.03);
    const hi=moderate?quantile(g,.85):target+6;
    const bg=[0,0,0],rgb=[0,0,0];
    let n=0;
    for(const p of ring)if(data[p+1]>=lo && data[p+1]<=hi){
      for(let k=0;k<3;k++)bg[k]+=data[p+k];
      n++;
    }
    if(n<16)return null;
    for(const i of core)for(let k=0;k<3;k++)rgb[k]+=data[4*i+k];
    for(let k=0;k<3;k++){rgb[k]/=core.length;bg[k]/=n;}
    const depth=bg[1]-rgb[1];
    const rg=100*Math.log(rgb[0]*bg[1]/(rgb[1]*bg[0]));
    const rb=100*Math.log(rgb[0]*bg[2]/(rgb[2]*bg[0]));
    if(!Number.isFinite(rg+rb))return null;
    return {score:.6*rg+.4*rb,depth,rg,rb};
  }

  // Remove broad residual shading on densely sampled transmitted fields.
  // The paired local background cancels channel gains but not spatially
  // varying contrast (e.g. veiling glare). Estimate the trend in one image,
  // without using registration, previous frames or the order of detections.
  function correctShading(colonies,reference,dish) {
    const points=reference.filter(p=>p.backgroundWeight>0 && p.score>0);
    if(points.length<100)return;
    const scores=points.map(p=>p.score).sort((a,b)=>a-b);
    const lo=quantile(scores,.5),hi=quantile(scores,.95);
    // Winsorize weak cores and the upper tail so a few extremes cannot
    // determine the correction. Smooth on a fixed grid in dish coordinates.
    const n=9,side=2*n+1,grid=new Float64Array(side*side);
    const scale=n/dish.major,span2=(.8*n)**2;
    const x=new Float64Array(points.length),y=new Float64Array(points.length);
    const z=new Float64Array(points.length);
    let sum=0;
    for(let i=0;i<points.length;i++){
      const p=points[i];
      x[i]=(p.x-dish.x)*scale+n;
      y[i]=(p.y-dish.y)*scale+n;
      z[i]=Math.max(lo,Math.min(hi,p.score));
      sum+=z[i];
    }
    const mean=sum/points.length;
    for(let row=0;row<side;row++)for(let col=0;col<side;col++){
      let weight=0,total=0;
      for(let i=0;i<x.length;i++){
        const d=((x[i]-col)**2+(y[i]-row)**2)/span2;
        if(d>=1)continue;
        const w=(1-d)**4;
        weight+=w;
        total+=w*(z[i]-mean);
      }
      // Compensate for the clipped lower half. Fade out sparse estimates.
      grid[row*side+col]=-2*total/(mean*Math.max(10,weight));
    }
    for(const p of colonies){
      const u=(p.x-dish.x)*scale+n,v=(p.y-dish.y)*scale+n;
      const k=Math.floor(u)+side*Math.floor(v),a=u%1,b=v%1;
      const logGain=(1-b)*((1-a)*grid[k]+a*grid[k+1])+b*((1-a)*grid[k+side]+a*grid[k+side+1]);
      p.score*=Math.exp(Math.max(-.3,Math.min(.3,logGain)));
    }
  }

  // Ray medians quantize a two-pixel radius to 1.5 or 2.5. Measure the
  // connected half-height footprint instead. A streak runs out of the
  // window, a crescent shifts its centroid and a hollow ring has no core.
  function smallFootprint(data,w,x,y,sign,level) {
    const queue=[60], seen=new Uint8Array(121), pixels=[];
    seen[60]=1;
    let area=0,sx=0,sy=0,xx=0,yy=0,xy=0;
    for(let j=0;j<queue.length;j++){
      const i=queue[j],u=i%11-5,v=Math.floor(i/11)-5;
      const p=4*((y+v)*w+x+u);
      if((data[p+1]-level)*sign<0 || data[p+3]<240) {
        if(!j)return null;
        continue;
      }
      if(Math.max(Math.abs(u),Math.abs(v))===5)return null;
      sx+=u;sy+=v;xx+=u*u;yy+=v*v;xy+=u*v;
      for(const k of [i-1,i+1,i-11,i+11])if(!seen[k]){seen[k]=1;queue.push(k);}
      pixels.push(p/4);
      area++;
    }
    if(area<5 || area>55 || Math.hypot(sx,sy)>area*.95)return null;
    xx-=sx*sx/area;yy-=sy*sy/area;xy-=sx*sy/area;
    const delta=Math.hypot(xx-yy,2*xy),sum=xx+yy;
    const circularity=Math.sqrt(Math.max(0,sum-delta)/(sum+delta));
    if(circularity<.65 || sum>area*area*.195)return null;
    return {area,circularity,radius:Math.sqrt(area/Math.PI),pixels};
  }

  function fieldSpots({data,width:w,height:h}, dish, cfg) {
    // Apply the optional cast correction to detection gates only. Score and
    // display the original pixels, without a second image-sized RGBA buffer.
    const gain=(p,k)=>gainAt(k===0?dish.redGain:dish.blueGain,dish.slopes,k,(p/4)%w-w/2,Math.floor(p/4/w)-h/2);
    const red=p=>Math.min(255,Math.round(data[p]*(dish.slopes?gain(p,0):dish.redGain)));
    const blue=p=>Math.min(255,Math.round(data[p+2]*(dish.slopes?gain(p,2):dish.blueGain)));
    const size=Math.sqrt(dish.major*dish.minor);
    const x0=Math.max(0,Math.floor(dish.x-dish.major)), x1=Math.min(w,Math.ceil(dish.x+dish.major));
    const y0=Math.max(0,Math.floor(dish.y-dish.major)), y1=Math.min(h,Math.ceil(dish.y+dish.major));
    // Integral images only cover the bounding square. Each scale compares
    // a core with its neighborhood in constant time, in either polarity.
    const stride=x1-x0+1, n=stride*(y1-y0+1), origin=y0*stride+x0;
    const lum=new Uint32Array(n), tint=new Int32Array(n);
    for (let y=y0;y<y1;y++) {
      let sum=0, color=0;
      for (let x=x0;x<x1;x++) {
        const p=4*(y*w+x), q=(y+1)*stride+x+1-origin;
        const R=red(p), B=blue(p);
        sum+=(R+2*data[p+1]+B+2)>>2;
        color+=R-B;
        lum[q]=sum+lum[q-stride]; tint[q]=color+tint[q-stride];
      }
    }
    function mean(table,i,r) {
      const a=i-r*stride, b=i+(r+1)*stride;
      return (table[b+r+1]-table[b-r]-table[a+r+1]+table[a-r])/(2*r+1)**2;
    }
    function distance(x,y) {
      const dx=x-dish.x, dy=y-dish.y;
      return dish.a*dx*dx+2*dish.b*dx*dy+dish.c*dy*dy;
    }
    const contrast=darkField({data,width:w,height:h},dish);
    // Reserve the wider search and strict dark-core gates for high contrast.
    // Moderate transmission shares the normal search and 7% rim margin.
    const dark=contrast>32;
    const moderate=contrast>0 && !dark;
    const bound=dark ? .985**2:.93**2;
    const candidates=[], response=new Float32Array(n);
    // Scale the search with the observed dish, not the phone's frame.
    // Keep a margin inside the plastic rim, also on oblique views.
    const threshold=cfg.threshold*0.40;
    // Cache the exact inclusive span of each ellipse row for all scales.
    // Keep the original boundary comparisons even at sub-pixel tangencies.
    const left=new Int32Array(h), right=new Int32Array(h);
    for(let y=y0;y<y1;y++){
      let a=x0,b=x1;
      while(a<b && distance(a,y)>bound)a++;
      while(b>a && distance(b-1,y)>bound)b--;
      left[y]=a;right[y]=b;
    }
    const radii=new Set([...(dark?[.0028,.0058,.019]:[]),0.0045,0.0075,0.009,0.011,0.015].map(f=>Math.max(1,Math.round(size*f))));
    // Add fixed pixel scales below the dish-relative minimum. Peaks at
    // these scales must not displace larger, better sampled detections.
    const fine=!cfg.preview && cfg.minArea<=55;
    const finePeaks=[];
    const scales=fine?new Set([...radii,1,2]):radii;
    for (const r of scales) {
      const normalScale=radii.has(r);
      // Hoist rectangle offsets and areas. Preserve operation order, including
      // the Float32 rounding before peak comparisons and the original ties.
      const outer=2*r+1, area=outer**2, surround=(2*outer+1)**2;
      const tl=-r*stride-r, tr=tl+outer, bl=tl+outer*stride, br=bl+outer;
      const a=-outer*stride-outer, b=a+2*outer+1, c=a+(2*outer+1)*stride, d=c+2*outer+1;
      for (let y=y0+outer;y<y1-outer;y++) {
        const start=Math.max(left[y],x0+outer),end=Math.min(right[y],x1-outer);
        const row=y*stride-origin;
        for(let i=row+start;i<row+end;i++){
          const dl=(lum[i+br]-lum[i+bl]-lum[i+tr]+lum[i+tl])/area-
            (lum[i+d]-lum[i+c]-lum[i+b]+lum[i+a])/surround;
          const dc=(tint[i+br]-tint[i+bl]-tint[i+tr]+tint[i+tl])/area-
            (tint[i+d]-tint[i+c]-tint[i+b]+tint[i+a])/surround;
          response[i]=dark?-dl:Math.max(Math.abs(dl),dc*0.88);
        }
      }
      for (let y=y0+outer;y<y1-outer;y++) {
        const start=Math.max(left[y],x0+outer),end=Math.min(right[y],x1-outer);
        for (let x=start;x<end;x++) {
          const i=y*stride+x-origin, v=response[i];
          if (v<threshold*0.55 || v<response[i-1] || v<=response[i+1] || v<response[i-stride] || v<=response[i+stride] ||
            v<response[i-stride-1] || v<response[i-stride+1] || v<response[i+stride-1] || v<response[i+stride+1]) continue;
          const peak={x,y,r,v};
          if(fine && r<=3 && v>=threshold*.85)finePeaks.push(peak);
          if(normalScale)candidates.push(peak);
        }
      }
    }
    // Inspect the strongest local maxima first. Mark occupied disks only
    // after validation, so a spurious peak cannot hide a real neighbor.
    candidates.sort((a,b)=>b.v-a.v);
    const colonies=[], taken=new Uint8Array(n);
    const directions=Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/8),Math.sin(i*Math.PI/8)]);
    const offsetsByDistance=Array.from({length:Math.max(9,Math.round(2.6*Math.max(...radii)+1))+1},
      (_,d)=>directions.map(([u,v])=>Math.round(d*u)+stride*Math.round(d*v)));
    const lights=new Float64Array(16),colors=new Float64Array(16),scratch=new Float64Array(16);
    for (const {x,y,r,v} of candidates) {
      const i=y*stride+x-origin;
      if (taken[i] || !contrast && (taken[i-r] || taken[i+r] || taken[i-r*stride] || taken[i+r*stride])) continue;
      const s=Math.round(r*(dark ? .57 : .36)), ring=Math.round(2.6*r+1);
      if (x-ring-s<x0 || x+ring+s>=x1 || y-ring-s<y0 || y+ring+s>=y1) continue;
      let l=mean(lum,i,s);
      const t=mean(tint,i,s);
      if(dark)l=Math.min(l,mean(lum,i,r)+v*.19);
      if ((!dark && (t<3 || t>58)) || l<60 || l>225 || data[4*(y*w+x)+3]<240) continue;
      const offsets=offsetsByDistance[ring];
      for(let j=0;j<16;j++){
        lights[j]=mean(lum,i+offsets[j],s);
        colors[j]=mean(tint,i+offsets[j],s);
      }
      scratch.set(lights);
      const dl=l-selectMiddle(scratch);
      scratch.set(colors);
      const dc=t-selectMiddle(scratch);
      const color=!dark && dc*0.88>Math.abs(dl);
      const strength=color?dc:Math.abs(dl);
      if(contrast && dl>=-threshold*.6)continue;
      if (dark ? dl> -threshold || -dl<v*.65 : strength<threshold || strength<0.84*v || dc< -5 || (dl<0 && dc<0 && t<12)) continue;
      const sign=color?1:Math.sign(dl);
      const center=color?t:l, samples=color?colors:lights;
      let support=0;
      for (const v of samples) if ((center-v)*sign>strength*0.43) support++;
      const crowded=contrast && dl< -10 && dc>5.5;
      if (dark ? support<9 : support<(crowded?9:11) || (dc<2 && support<13)) continue;
      // Estimate the half-contrast radius on 16 rays. Limit the effect of
      // a few rays running into a neighboring spot on a crowded plate.
      const radii=[];
      for (let j=0;j<16;j++) {
        let d=1;
        for (;d<ring;d++) {
          const q=i+offsetsByDistance[d][j];
          if ((center-mean(color?tint:lum,q,s))*sign>=strength*0.5) break;
        }
        radii.push(d-0.5);
      }
      let radius=median(radii.slice());
      // A rounded ray can assign just 7 px² to a 4 px wide dot. On these
      // tiny, isolated peaks count actual half-contrast pixels and reject
      // narrow scratches or a continuation into a larger object.
      if(dark && radius<2 && r<=2 && support>=14 && strength>=12){
        const p=4*(y*w+x)+1,cut=data[p]+strength*.7;
        let pixels=0,xx=0,yy=0,border=false;
        for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
          if(data[p+4*(dy*w+dx)]>=cut)continue;
          if(Math.abs(dx)===3 || Math.abs(dy)===3)border=true;
          pixels++;xx+=dx*dx;yy+=dy*dy;
        }
        if(!border && Math.max(xx,yy)<2.5*Math.min(xx,yy))radius=Math.sqrt(pixels/Math.PI);
      }
      if (radius<size*(dark ? .0032 : .005) || radius>size*(dark ? .033 : .024) || radius<r*0.82 || radius>r*2.3+0.5) continue;
      let variance=0;
      const cap=dark ? .59 : dc>3 && strength>7 ? 0.64 : 0.85;
      for (const d of radii) variance+=Math.min((d-radius)**2,(cap*radius)**2);
      const circularity=1-Math.sqrt(variance/16)/radius;
      const area=Math.round(Math.PI*radius**2);
      if (circularity<cfg.circularity || area<cfg.minArea || area>cfg.maxArea) continue;
      const rs=[],gs=[],bs=[],rg=[],core=[];
      const coreR2=radius*radius*(dark ? .54 : .4);
      const win=dark?Math.ceil(Math.sqrt(coreR2)):r;
      for (let dy=-win;dy<=win;dy++) for (let dx=-win;dx<=win;dx++) {
        if (dx*dx+dy*dy>coreR2) continue;
        const p=4*((y+dy)*w+x+dx);
        core.push(p/4);
        rs.push(data[p]);gs.push(data[p+1]);bs.push(data[p+2]);
      }
      if(dark || moderate){
        // Specular centres can occupy almost half the core. Estimate the
        // diffuse level from the lower third before excluding the halo.
        // In moderate contrast trim only clear highlights above the median.
        const sorted=gs.slice().sort((a,b)=>a-b);
        const diffuse=moderate?sorted[sorted.length>>1]+8:
          sorted[Math.floor(sorted.length/3)]+(sorted.length<30 ? 6 : 0);
        for(let j=core.length-1;j>=0;j--)if(gs[j]>diffuse){
          core.splice(j,1);rs.splice(j,1);gs.splice(j,1);bs.splice(j,1);
        }
      }
      for (const [u,v] of directions) {
        const p=4*((y+Math.round(v*ring))*w+x+Math.round(u*ring));
        rg.push(red(p)-data[p+1]);
      }
      const rgb=[median(rs),median(gs),median(bs)];
      const redGain=gain(4*(y*w+x),0),blueGain=gain(4*(y*w+x),2);
      const R=Math.round(rgb[0]*redGain),G=rgb[1],B=Math.round(rgb[2]*blueGain);
      const local=median(rg);
      const rim=distance(x,y)>0.84**2;
      // Glare and lettering can both have strong contrast. Weakly tinted
      // spots need especially consistent support around the circumference.
      let measurement;
      if(dark){
        measurement=transmission(data,w,h,x,y,radius,core,size);
        if(!measurement)continue;
        const {depth,rg,rb}=measurement;
        if(rb<depth*.14 || strength<depth*.47 || depth<threshold*1.4 || depth>90 || rg<-.8 || rb<1 || rg+.45*rb<2 ||
           gs[0]<G-28 || G<95 || gs[gs.length-1]>G+24)continue;
        if(radius>=2.5 && radius<size*.008 && rb<depth*.20 && circularity<.7)continue;
        if(radius<size*.007 && (strength<depth*.54 || circularity<.65 && support<12))continue;
        if(rim && (depth<9 || rg+.35*rb<3 || support<10 || radius<size*.005))continue;
        if(distance(x,y)>.9**2 && (support<10 || circularity<.65 || radius<size*.008 || rg<2 || rb<7 || strength<depth*.52))continue;
        // Reject the long dark arcs and bright plastic ridges. Check along
        // the fitted ellipse, where an arc persists but an isolated disk ends.
        if(distance(x,y)>.925**2){
          if(radius<size*.011 || radius>size*.027 || (distance(x,y)>.96**2 && circularity<.75))continue;
          const dx=x-dish.x,dy=y-dish.y;
          const nx=dish.a*dx+dish.b*dy,ny=dish.b*dx+dish.c*dy;
          const scale=1.85*radius/Math.hypot(nx,ny);
          const tx=Math.round(scale*ny),ty=Math.round(scale*nx);
          if(Math.abs(tx)+s>Math.min(x-x0,x1-x-1)||Math.abs(ty)+s>Math.min(y-y0,y1-y-1))continue;
          const step=ty*stride-tx;
          if((mean(lum,i-step,s)+mean(lum,i+step,s))/2-l<depth*.36)continue;
        }
        measurement.backgroundWeight=Math.min(1,1-5*(Math.sqrt(distance(x,y))-.87));
        if(colonies.some(p=>(p.x-x)**2+(p.y-y)**2<(.78*(p.radius+radius))**2))continue;
      }else{
        if(contrast){
          if(rim && dc<1 && circularity<.72)continue;
          if(strength<8 && dc<3.5 && circularity<.73)continue;
          if(radius>=3 && radius<size*.006 && dl< -18 && dc<-.36*dl && dc<8)continue;
          if(colonies.some(p=>(p.x-x)**2+(p.y-y)**2<(.76*(p.radius+radius))**2))continue;
        }
        if (Math.round(rs[rs.length-1]*redGain)>241 || R<G-1 || R-B<4 || local>21) continue;

        if (rim && (support<(crowded?10:12) || dc<3 && (dl<10 || R-G<local+1))) continue;
        if (strength<6 && (radius<size*0.007 || support<13)) continue;
        if (Math.abs(dl)>80 || (dl>0 && t<12 && l>188)) continue;
        if (dc<2) {
          if (circularity<0.67 && support<16) continue;
          if (dl>0 && (dl<7 || radius<size*0.007 || (dl>25 && l>188))) continue;
          if (dl<0 && R-G<=local && (dl< -23 || rim)) continue;
          if (dl<0 && circularity<0.72 && (support<15 || R-G<=local)) continue;
        }
        if (dc<3 && dl>0 && lights.some(v=>v>l+15)) continue;
      }
      const block=Math.round((dark?1.12:1.08)*radius);
      for(let dy=-block;dy<=block;dy++)for(let dx=-block;dx<=block;dx++)
        if (dx*dx+dy*dy<=block*block) taken[i+dy*stride+dx]=1;
      const glare=lights.some(v=>v>228) || Math.max(...lights)-Math.min(...lights)>65;
      const edge=distance(x,y)>0.78**2;
      const {score,backgroundWeight=1}=measurement||fieldRedness(data,w,h,x,y,radius,core);
      const broad=moderate && transmission(data,w,h,x,y,radius,core,size,true);
      const sampling=cfg.compact?undefined:{kind:'field',coreRadius:Math.sqrt(coreR2),windowRadius:win,pixels:Int32Array.from(core)};
      colonies.push({...(dark?{depth:measurement.depth}:{}),x,y,radius,area,circularity,rgb,score,
        ...(broad?{depth:broad.depth,score:.6*score+.4*broad.score}:{}),backgroundWeight,penalty:0,edge,glare,sampling,xmin:Math.ceil(x-radius),xmax:Math.floor(x+radius),
        ymin:Math.ceil(y-radius),ymax:Math.floor(y+radius)});
    }
    // Revisit small, isolated peaks only after larger spots have claimed
    // their cores. Test a second, wider surround to reject halos and ink.
    const established=colonies.slice();
    for(const {x,y,v} of finePeaks.sort((a,b)=>b.v-a.v)){
      const i=y*stride+x-origin;
      if(taken[i] || distance(x,y)>(dark ? .925 : .89)**2 || x<x0+11 || y<y0+11 || x>=x1-11 || y>=y1-11)continue;
      const p=4*(y*w+x), green=data[p+1];
      if(green<95 || green>220 || data[p+3]<240)continue;
      const ring=contrast && !dark ? 9 : 7;
      for(let j=0;j<16;j++){
        const q=i+offsetsByDistance[ring][j];
        lights[j]=mean(lum,q,1);
        colors[j]=mean(tint,q,1);
      }
      scratch.set(lights);
      const bg=selectMiddle(scratch),dl=mean(lum,i,1)-bg,sign=Math.sign(dl);
      scratch.set(colors);
      const dc=mean(tint,i,1)-selectMiddle(scratch);
      if((contrast && dl>0) || Math.abs(dl)<Math.max(threshold*1.7,6,v*.8) || dc<(dl<0?2.5:-1))continue;
      if(!contrast && dl>0 && (dl<10 || data[p]-data[p+2]<9 || distance(x,y)>.81**2))continue;
      // A reflection crossing the rim has both a bright and a dark flank.
      if(!dark && distance(x,y)>.8**2 && Math.max(...lights)-Math.min(...lights)>.75*Math.abs(dl))continue;
      let interrupted=0;
      for(const l of lights)if(sign*(l-bg)>.48*Math.abs(dl) || sign*(l-bg)<-Math.abs(dl))interrupted++;
      if(interrupted>(dark?3:0))continue;
      const shape=smallFootprint(data,w,x,y,sign,green-.53*dl);
      if(!shape || shape.area<cfg.minArea || shape.area>cfg.maxArea || shape.circularity<cfg.circularity)continue;
      const {radius,area,circularity,pixels}=shape;
      if(colonies.some(c=>(c.x-x)**2+(c.y-y)**2<(c.radius+radius+1)**2))continue;
      const core=[],rs=[],gs=[],bs=[],win=Math.ceil(radius),coreR2=radius*radius*.4;
      for(let dy=-win;dy<=win;dy++)for(let dx=-win;dx<=win;dx++){
        if(dx*dx+dy*dy>coreR2)continue;
        const q=(y+dy)*w+x+dx;
        if(!pixels.includes(q))continue;
        core.push(q);rs.push(data[4*q]);gs.push(data[4*q+1]);bs.push(data[4*q+2]);
      }
      const rgb=[median(rs),median(gs),median(bs)];
      const m=dark?transmission(data,w,h,x,y,radius,core,size):fieldRedness(data,w,h,x,y,radius,core);
      if(!m || !Number.isFinite(m.score))continue;
      if(dark && (m.rb<Math.max(3,.16*m.depth) || m.rg<1 || m.depth<10 || m.depth>60 || -dl<.55*m.depth))continue;
      if(dark && distance(x,y)>.89**2 && (shape.area<10 || m.rb<5 || m.rg<1.8 || interrupted>1))continue;
      if(!dark && dl<0 && (m.score<1.3 || dc<.16*-dl))continue;
      const sampling=cfg.compact?undefined:{kind:'field',coreRadius:Math.sqrt(coreR2),windowRadius:win,
        pixels:Int32Array.from(core),footprint:Int32Array.from(pixels)};
      // Small cores have noisier colour. Shrink toward the regular spots'
      // median with half weight at six samples, keeping the original RGB.
      const backgroundWeight=Math.min(m.backgroundWeight??1,core.length/(core.length+6));
      const xs=pixels.map(i=>i%w),ys=pixels.map(i=>Math.floor(i/w));
      colonies.push({x,y,radius,area,circularity,rgb,score:m.score,...(dark?{depth:m.depth}:{}),backgroundWeight,
        penalty:0,edge:distance(x,y)>.78**2,glare:false,sampling,xmin:Math.min(...xs),xmax:Math.max(...xs),
        ymin:Math.min(...ys),ymax:Math.max(...ys)});
      taken[i]=1;
    }
    const reference=established.length?established:colonies;
    // P3 to sRGB can amplify chroma differences on otherwise similar
    // cores. Give the more stable relative green attenuation some extra
    // weight, capped so a deep shadow cannot dominate a weak colour.
    if(dark && colonies.length){
      const typical=median(reference.map(p=>p.depth));
      for(const p of colonies)p.score*=Math.min(2,(p.depth/typical)**1.4);
    }
    if(moderate && established.length>=100){
      const depths=established.map(p=>p.depth).filter(Number.isFinite);
      const typical=median(depths);
      if(typical>8){
        for(const p of established)if(Number.isFinite(p.depth)){
          p.score*=Math.max(.6,Math.min(1.8,p.depth/typical));
        }
        correctShading(colonies,established,dish);
      }
    }
    // Shrink less reliable backgrounds toward the centre, never toward white.
    const scores=reference.filter(c=>c.backgroundWeight>0).map(c=>c.score).sort((a,b)=>a-b);
    const center=scores.length ? quantile(scores,0.5) : 0;
    for (const c of colonies) if (c.backgroundWeight<1) {
      c.score=center+(c.score-center)*c.backgroundWeight;
    }
    return colonies;
  }

  // Large photos get a second draw from the original when a complete pale
  // plate is visible. Keep previous sampling for close-ups and dense crops.
  function analysisSize(w,h,live=false,preview=null) {
    // Retain the historical 1600 px input for reproducible accuracy runs.
    return scaledSize(w,h,live ? 1600 : preview && findDish(preview) ? 2048 : 1344);
  }
  function previewSize(w,h) { return scaledSize(w,h,800); }
  function scaledSize(w,h,cap) {
    const scale=Math.min(1,cap/Math.max(w,h));
    return {width:Math.max(1,Math.round(w*scale)),height:Math.max(1,Math.round(h*scale))};
  }

  function detect({ data, width: w, height: h }, options = {}) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || data?.length !== 4 * w * h) {
      throw new TypeError('需要完整的 RGBA 图像');
    }
    const cfg = { ...defaults, ...options };
    if (cfg.preview) cfg.compact=true;
    if (['auto','field','dense'].includes(cfg.scene)) {
      const frame={data,width:w,height:h}, dish=findDish(frame);
      if (dish) {
        const colonies=fieldSpots(frame,dish,cfg);
        colonies.sort((a,b)=>a.ymin-b.ymin || a.xmin-b.xmin);
        return rank(colonies,[],cfg,dish);
      }
    }
    const n = w * h, mask = new Uint8Array(n), delta = new Float32Array(n);
    const valid = new Uint8Array(n), bg = background(data, w, h);
    for (let y = 0; y < h; y++) {
      const [top, bottom, fy] = bg.ys[y];
      for (let x = 0; x < w; x++) {
        const i = y * w + x, p = i * 4, r = data[p], g = data[p+1], b = data[p+2];
        // Reject pixels that cannot pass any of the three foreground gates
        // before interpolating three independent backgrounds.
        if (data[p+3] < 240 || r-g < Math.min(9,cfg.threshold) || r-b<4 || Math.min(r,g,b)>223) continue;
        const col=bg.xs[x], left=col[0], right=col[1], fx=col[2];
        const a = top * bg.cols + left, c = bottom * bg.cols + left;
        const k = right - left;
        const tl = (1 - fy) * (1 - fx), tr = (1 - fy) * fx;
        const bl = fy * (1 - fx), br = fy * fx;
        const localL = tl * bg.lum[a] + tr * bg.lum[a+k] + bl * bg.lum[c] + br * bg.lum[c+k];
        const localRed = tl * bg.red[a] + tr * bg.red[a+k] + bl * bg.red[c] + br * bg.red[c+k];
        const localRG = tl * bg.rg[a] + tr * bg.rg[a+k] + bl * bg.rg[c] + br * bg.rg[c+k];
        const l = light(r, g, b);
        // Bright, near-neutral specular pixels do not vote on colour or seed an object.
        if (l - localL > 24 && Math.max(r,g,b)-Math.min(r,g,b) < 19) continue;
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
      const scores = [], rs = [], gs = [], bs = [], core = [];
      for (let j = 0; j < area; j++) {
        const q = queue[j];
        if (!valid[q]) continue;
        if (!cfg.compact) core.push(q);
        scores.push(delta[q]); rs.push(data[q*4]); gs.push(data[q*4+1]); bs.push(data[q*4+2]);
      }
      // Copy before flood() reuses queue. Filled holes belong only to the footprint.
      const footprint=cfg.compact?null:queue.slice(0,area);
      const sampling=cfg.compact?undefined:{kind:'pigment',footprint,coreRadius:null,
        pixels:votes===area?footprint:Int32Array.from(core)};
      colonies.push({ ...shape, sampling, score: median(scores), rgb: [median(rs), median(gs), median(bs)] });
    }
    if (cfg.scene !== 'pigment') {
      addPale(data, w, h, cfg, colonies, mask, queue, flood);
      colonies.sort((a,b) => a.ymin - b.ymin || a.xmin - b.xmin);
    }
    return rank(colonies,rejected,cfg,null);
  }

  function rank(colonies,rejected,cfg,dish) {
    // Spatial IDs are independent of redness rank within this frame.
    colonies.forEach((c, i) => { c.id = i+1; });
    colonies.sort((a,b) => b.score-a.score || a.id-b.id);
    colonies.forEach((c,i) => { c.rank = i+1; });
    if (cfg.preview) {
      // Live overlays need only geometry, order and a total. Avoid structured
      // cloning hundreds of score records, masks and significance values.
      return {dish,count:colonies.length,colonies:colonies.map(({x,y,radius,id,rank})=>({x,y,radius,id,rank}))};
    }
    if (cfg.compact) return {dish,colonies:colonies.map(({x,y,id,score})=>({x,y,id,score}))};
    return { colonies, rejected, stats:plateStats(colonies), dish };
  }
  function workerSource() {
    return "(" + installDetector.toString() + ")();\nself.onmessage=({data})=>self.postMessage(ColonyDetector.detect(data.frame,data.config));";
  }
  const api = { previewSize, findDish, detect, analysisSize, defaults, presets, redness, workerSource, plateStats, screening };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ColonyDetector = api;
})();
