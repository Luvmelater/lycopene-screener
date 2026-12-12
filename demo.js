/* Deterministic optical simulation. The detector only receives the finished pixels. */
(() => {
  'use strict';
  const width = 800, height = 510, cx = 400, cy = 255, radius = 224;
  const specimens = [
    [-74,-159,7],[18,-177,6],[89,-137,9],[-127,-99,8],[-42,-95,10],[36,-111,7],
    [144,-76,8],[-163,-36,7],[-88,-31,8],[-13,-46,9],[67,-45,7],
    [122,-9,10],[-132,34,8],[-64,39,7],[9,14,11],[66,46,8],[158,50,6],
    [-119,99,7],[-52,103,8],[25,93,7],[93,116,8],[-35,165,7],[42,159,8],[7,-157,4]
  ];
  function makeDemo() {
    const data = new Uint8ClampedArray(width*height*4);
    let seed = 7423;
    const noise = () => ((seed = (Math.imul(1664525,seed)+1013904223) >>> 0)/4294967296);
    const put = (x,y,c) => {
      const p = (y*width+x)*4;
      data[p]=c[0]; data[p+1]=c[1]; data[p+2]=c[2]; data[p+3]=255;
    };
    const blend = (x,y,c,alpha) => {
      const p = (y*width+x)*4;
      for (let k=0;k<3;k++) data[p+k] += (c[k]-data[p+k])*alpha;
    };
    for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
      const dx=x-cx, dy=y-cy, d=Math.hypot(dx,dy), t=d/radius;
      const theta=Math.atan2(dy,dx);
      const grain=(noise()-0.5)*6, glow=Math.max(0,1-d/560);
      let color=[13+10*glow,22+12*glow,36+14*glow];
      if (x%20===0 && y%20===0) color=color.map(v=>v+19);
      if (d<radius+7) {
        const shadow=Math.max(0,1-Math.abs(d-radius-2)/5);
        color=color.map(v=>v*(1-shadow*0.4));
      }
      if (d<radius) {
        const edge=1-t;
        const band=(center,spread)=>Math.exp(-((d-center)**2)/(2*spread**2));
        const rim=band(radius-2,1.2)*68+band(radius-5.7,0.85)*70+band(radius-11,1.15)*42;
        const reflect=0.55+0.45*Math.cos(2*theta-0.8);
        if (edge<0.055) color=[49+rim*(1.05+reflect),56+rim*(0.85+reflect),54+rim*(0.65+reflect)];
        else {
          const waves=1.5*Math.sin(dx/17+Math.sin(dy/21))+1.7*Math.sin((dx+dy)/27);
          const tone=8*(1-t*t)-11*dy/radius-7*dx/radius+grain+waves;
          const meniscus=13*band(radius-16,2)-10*band(radius-21,3);
          color=[202+tone+meniscus,155+tone*1.05+meniscus,89+tone*1.12+meniscus];
        }
      }
      put(x,y,color);
    }
    // Fine suspended particles keep the agar visibly textured at inspection scale.
    for(let n=0;n<1800;n++){
      const dx=Math.floor((noise()*2-1)*radius), dy=Math.floor((noise()*2-1)*radius);
      if(Math.hypot(dx,dy)>radius-18) continue;
      blend(cx+dx,cy+dy,noise()>0.5?[255,230,172]:[109,74,36],0.08+noise()*0.16);
    }
    function colony(dx,dy,r,color) {
      const px=cx+dx, py=cy+dy;
      for(let y=py-r-3;y<=py+r+3;y++) for(let x=px-r-3;x<=px+r+3;x++) {
        const u=(x-px)/r, v=(y-py)/r, d=Math.hypot(u,v);
        if (d>1.2) continue;
        if (d>=1) {blend(x,y,[113,76,39],(1.2-d)*0.8);continue;}
        const shine=22*Math.exp(-((u+.28)**2+(v+.36)**2)/0.13);
        const shade=7*(1-d*d)-13*d**5-4*v+shine+(noise()-.5)*5;
        blend(x,y,color.map(value=>value+shade),Math.min(1,(1-d)*r*1.7));
        const glint=Math.exp(-((u+.32)**2/0.014+(v+.38)**2/0.009));
        blend(x,y,[254,245,220],glint*0.84);
      }
    }
    specimens.forEach(([x,y,r],i)=>{
      const pigment=((i*13+3)%25)/26;
      colony(x,y,r,[197-45*pigment,115-77*pigment,61-33*pigment]);
    });
    // Two fused colonies and a short curved streak serve as deliberate distractors.
    colony(-5,58,7,[172,79,47]); colony(4,61,7,[172,79,47]);
    for(let step=0;step<32;step+=2) colony(93+step,-96+Math.round(Math.sin(step/16)*5),3,[173,88,52]);
    return {width,height,data};
  }
  const api={makeDemo, locations:specimens.map(([x,y,r])=>({x:x+cx,y:y+cy,r}))};
  if(typeof module==='object' && module.exports) module.exports=api;
  else globalThis.ColonyDemo=api;
})();
