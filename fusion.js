// Registration uses only spatial coordinates. Scores, ID numbers and ranks
// enter after a one-to-one mapping to the primary image has been established.
(function installFusion(){
  'use strict';
  const detector=typeof module==='object'?require('./detector.js'):globalThis.ColonyDetector;
  const rad=Math.PI/180;
  function canonical({dish,colonies}){
    if(dish){
      // Positive symmetric square root of the fitted conic. Unlike principal
      // axes this does not flip or swap axes when a dish is nearly circular.
      const {a,b,c}=dish,s=Math.sqrt(a*c-b*b),k=Math.sqrt(a+c+2*s);
      return colonies.map(p=>{
        const x=p.x-dish.x,y=p.y-dish.y;
        return {x:((a+s)*x+b*y)/k,y:(b*x+(c+s)*y)/k};
      });
    }
    // Component mode has no trustworthy rim. Use the centroid and RMS
    // spread of the cloud, then estimate residual scale during registration.
    const mean=f=>colonies.reduce((sum,p)=>sum+f(p),0)/colonies.length;
    const x=mean(p=>p.x),y=mean(p=>p.y);
    const scale=Math.sqrt(2*mean(p=>(p.x-x)**2+(p.y-y)**2));
    return colonies.map(p=>({x:(p.x-x)/scale,y:(p.y-y)/scale}));
  }

  function mapPoint(p,m){
    const {x,y}=p,w=m[6]*x+m[7]*y+1;
    return {x:(m[0]*x+m[1]*y+m[2])/w,y:(m[3]*x+m[4]*y+m[5])/w};
  }

  // For each rotation, find a coherent translation peak. A spatial hash
  // restricts voting to nearby points rather than the Cartesian product.
  function seeds(raw,ref){
    const step=.014,side=25,mid=312,cell=step*12;
    const key=(x,y)=>x+128*y;
    const bins=new Uint16Array(side*side),grid=new Map(),votes=[];
    for(const p of ref){
      const k=key(Math.floor(p.x/cell),Math.floor(p.y/cell));
      if(!grid.has(k))grid.set(k,[]);
      grid.get(k).push(p);
    }
    for(let deg=0;deg<360;deg+=2){
      const co=Math.cos(deg*rad),si=Math.sin(deg*rad);
      bins.fill(0);
      for(const p of raw){
        const x=co*p.x-si*p.y,y=si*p.x+co*p.y;
        const col=Math.floor(x/cell),row=Math.floor(y/cell);
        for(let v=row-1;v<=row+1;v++)for(let u=col-1;u<=col+1;u++){
          const nearby=grid.get(key(u,v));
          if(!nearby)continue;
          for(const q of nearby){
            const dx=Math.round((q.x-x)/step),dy=Math.round((q.y-y)/step);
            if(Math.abs(dx)<=12 && Math.abs(dy)<=12)bins[mid+dx+side*dy]++;
          }
        }
      }
      let best=0,dx=0,dy=0;
      for(let j=-11;j<=11;j++)for(let i=-11;i<=11;i++){
        const k=mid+i+j*side;
        let n=bins[k];
        for(let t=k-side;t<=k+side;t+=side)n+=bins[t-1]+bins[t]+bins[t+1];
        if(n>best){best=n;dx=i*step;dy=j*step;}
      }
      votes.push({deg,best,m:[co,-si,dx,si,co,dy,0,0]});
    }
    const peaks=[];
    for(const vote of votes.sort((a,b)=>b.best-a.best)){
      if(peaks.every(p=>Math.cos((p.deg-vote.deg)*rad)<.99 || Math.hypot(p.m[2]-vote.m[2],p.m[5]-vote.m[5])>=.035))peaks.push(vote);
      if(peaks.length===5)break;
    }
    return peaks;
  }

  function mutual(points,ref,limit){
    const near=new Int32Array(points.length).fill(-1),back=new Int32Array(ref.length).fill(-1);
    const dist=new Float64Array(points.length).fill(limit*limit);
    const reverse=new Float64Array(ref.length).fill(limit*limit);
    for(let i=0;i<points.length;i++){
      const {x,y}=points[i];
      for(let j=0;j<ref.length;j++){
        const dx=x-ref[j].x;
        if(Math.abs(dx)>limit)continue;
        const d=dx*dx+(y-ref[j].y)**2;
        if(d<dist[i]){dist[i]=d;near[i]=j;}
        if(d<reverse[j]){reverse[j]=d;back[j]=i;}
      }
    }
    const matches=[];
    near.forEach((j,i)=>{if(j>=0 && back[j]===i)matches.push({i,j,error:Math.sqrt(dist[i])});});
    return matches;
  }

  // Weighted least squares with pivoting. Start with a similarity transform,
  // progressing through affine to full perspective as more inliers lock in.
  function fit(raw,ref,matches,limit,model){
    const size=model==='proj'?8:model==='aff'?6:4,M=Array.from({length:size},()=>new Float64Array(size+1));
    function add(row,w){
      for(let i=0;i<size;i++)for(let j=0;j<=size;j++)M[i][j]+=w*row[i]*row[j];
    }
    for(const {i,j,error} of matches){
      const {x,y}=raw[i],{x:u,y:v}=ref[j],w=1-.75*(error/limit)**2;
      if(model==='proj'){
        add([x,y,1,0,0,0,-u*x,-u*y,u],w);
        add([0,0,0,x,y,1,-v*x,-v*y,v],w);
      }else if(model==='aff'){
        add([x,y,1,0,0,0,u],w);
        add([0,0,0,x,y,1,v],w);
      }else{
        add([x,-y,1,0,u],w);
        add([y,x,0,1,v],w);
      }
    }
    for(let i=0;i<size;i++){
      let p=i;
      for(let j=i+1;j<size;j++)if(Math.abs(M[j][i])>Math.abs(M[p][i]))p=j;
      [M[i],M[p]]=[M[p],M[i]];
      const divisor=M[i][i];
      if(Math.abs(divisor)<1e-8)return null;
      for(let j=i;j<=size;j++)M[i][j]/=divisor;
      for(let k=0;k<size;k++)if(k!==i){
        const f=M[k][i];
        for(let j=i;j<=size;j++)M[k][j]-=f*M[i][j];
      }
    }
    const params=M.map(row=>row[size]);
    if(model==='proj')return params;
    if(model==='aff')return [...params,0,0];
    const [a,b,c,d]=params;
    return [a,-b,c,b,a,d,0,0];
  }

  // Detached pairs may be close to each other. Measure isolation from
  // the second neighbour, then use the core only to seed the full fit.
  function core(points){
    const d=points.map(p=>points.map(q=>Math.hypot(p.x-q.x,p.y-q.y)).sort((a,b)=>a-b)[2]);
    const limit=d.slice().sort((a,b)=>a-b)[d.length>>1]*1.85;
    const keep=points.filter((_,i)=>d[i]<=limit);
    const list=keep.length>=points.length-2?keep:points;
    const mean=fn=>list.reduce((s,p)=>s+fn(p),0)/list.length;
    const x=mean(p=>p.x),y=mean(p=>p.y);
    const scale=Math.sqrt(2*mean(p=>(p.x-x)**2+(p.y-y)**2));
    return {x,y,scale,list};
  }

  function register(primary,other){
    const n=Math.min(primary.colonies.length,other.colonies.length);
    const fail=reason=>({accepted:false,reason,matches:[]});
    if(n<6)return fail('可匹配点不足');
    if(!!primary.dish!==!!other.dish)return fail('检测模式不同');
    const raw=canonical(other),ref=canonical(primary);
    if(!raw.concat(ref).every(p=>Number.isFinite(p.x+p.y)))return fail('点位退化');
    const candidates=[];
    const starts=seeds(raw,ref);
    let ratio=1;
    if(!primary.dish && n>=8 && Math.max(raw.length,ref.length)<=80){
      const a=core(raw),b=core(ref);
      if(a.scale>0 && b.scale>0 && (a.list.length<raw.length || b.list.length<ref.length)){
        ratio=b.scale/a.scale;
        for(const {m} of seeds(canonical({colonies:a.list}),canonical({colonies:b.list}))){
          const c=m[0]*ratio,s=m[3]*ratio;
          starts.push({m:[c,-s,b.x+b.scale*m[2]-c*a.x+s*a.y,
            s,c,b.y+b.scale*m[5]-s*a.x-c*a.y,0,0]});
        }
      }
    }
    for(const seed of starts){
      let m=seed.m;
      for(const cap of [.075,.062,.052,.045,.038,.033,.028,.022,.017,.013,.01,.008]){
        const pairs=mutual(raw.map(p=>mapPoint(p,m)),ref,cap);
        if(pairs.length<5)break;
        const model=pairs.length>=12 && cap<=.045?'proj':pairs.length>=8 && cap<=.062?'aff':'sim';
        const next=fit(raw,ref,pairs,cap,model);
        if(!next)break;
        m=next;
      }
      const det=m[0]*m[4]-m[1]*m[3],normSq=m[0]*m[0]+m[1]*m[1]+m[3]*m[3]+m[4]*m[4];
      const scale=det>0?Math.sqrt(det):NaN;
      if(!(scale/ratio>.75 && scale/ratio<1.3) || normSq/det>=2.6 || Math.hypot(m[6],m[7])>.32)continue;
      const matches=mutual(raw.map(p=>mapPoint(p,m)),ref,.009);
      const angle=(Math.atan2(m[3]-m[1],m[0]+m[4])/rad+360)%360;
      candidates.push({matches,angle,scale,matrix:m});
    }
    candidates.sort((a,b)=>b.matches.length-a.matches.length);
    const best=candidates[0];
    const second=best && candidates.find(c=>Math.cos((c.angle-best.angle)*rad)<.985);
    if(!best || best.matches.length<Math.max(6,n*.36))return fail('匹配不足');
    if(second && second.matches.length>=best.matches.length*.94)return fail('旋转方向不明确');
    return {...best,accepted:true};
  }

  const maxViews=8,maxSession=24;
  function fuse(views,rounds){
    if(views.length<2 || views.length>(rounds?maxSession:maxViews))throw new RangeError('超出同皿融合张数限制');
    if(rounds && (rounds.length!==views.length || rounds.some((r,i)=>!Number.isInteger(r) ||
      r<1 || (i?r<rounds[i-1]:r!==1) || rounds.filter(n=>n===r).length>(r===1?8:7))))throw new RangeError('轮次无效');
    const [primary,...others]=views;
    // Detector lists are sorted by score. Preserve their full-list ranks
    // before computing the median and sorting the primary list again.
    const colonies=primary.colonies.map((c,j)=>({...c,
      viewScores:[c.score,...others.map(()=>null)],
      viewRanks:[c.rank??j+1,...others.map(()=>null)]}));
    const registrations=others.map((other,index)=>{
      if(rounds?.[index+1]>1 && (!primary.dish || !other.dish || other.clipped))
        return {accepted:false,count:0,reason:'未检出完整皿边'};
      const start=Date.now();
      const {matches,...info}=register(primary,other);
      info.elapsedMs=Date.now()-start;
      for(const {i,j} of matches){
        colonies[j].viewScores[index+1]=other.colonies[i].score;
        colonies[j].viewRanks[index+1]=other.colonies[i].rank??i+1;
      }
      return {...info,count:matches.length,meanError:matches.length?
        matches.reduce((sum,m)=>sum+m.error,0)/matches.length:null};
    });
    for(const c of colonies){
      const scores=c.viewScores.filter(Number.isFinite).sort((a,b)=>a-b);
      c.views=scores.length;
      c.spread=scores[c.views-1]-scores[0];
      c.score=(scores[(c.views-1)>>1]+scores[c.views>>1])/2;
      if(rounds)c.roundStats=[...new Set(rounds)].map(round=>{
        const values=c.viewScores.filter((v,i)=>rounds[i]===round && Number.isFinite(v)).sort((a,b)=>a-b);
        const n=values.length;
        return {round,matched:n,total:rounds.filter(r=>r===round).length,
          median:n?(values[(n-1)>>1]+values[n>>1])/2:null,spread:n?values[n-1]-values[0]:null};
      });
    }
    colonies.sort((a,b)=>b.score-a.score || a.id-b.id);
    colonies.forEach((c,i)=>c.rank=i+1);
    return {...primary,colonies,stats:detector.plateStats(colonies),registrations};
  }

  function analyze({frame,config,extras=[],compactViews=[],rounds}){
    if(extras.length>=maxViews || extras.length+compactViews.length>=(rounds?maxSession:maxViews))
      throw new RangeError('超出同皿融合张数限制');
    const first=detector.detect(frame,config);
    if(!extras.length && !compactViews.length)return first;
    return fuse([first,...compactViews,...extras.map(input=>detector.detect(input,{...config,compact:true}))],rounds);
  }
  function workerSource(){
    return detector.workerSource()+'\n('+installFusion.toString()+')();\n'+
      'self.onmessage=({data})=>self.postMessage(ColonyFusion.analyze(data));';
  }
  const api={canonical,register,fuse,analyze,workerSource,maxViews,maxSession};
  if(typeof module==='object' && module.exports)module.exports=api;
  else globalThis.ColonyFusion=api;
})();
