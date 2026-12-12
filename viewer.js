// Image coordinates stay fixed while the CSS viewport and screen density change.
(() => {
  'use strict';
  const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
  function createView() {
    let zoom=1, center=null;
    function rect(box,w,h) {
      const scale=Math.min(box.width/w,box.height/h)*zoom;
      const position=(size,pixels,focus)=>{
        const span=pixels*scale;
        return span<=size ? (size-span)/2 : clamp(size/2-focus*scale,size-span,0);
      };
      const left=position(box.width,w,center?.x ?? w/2);
      const top=position(box.height,h,center?.y ?? h/2);
      return {left,top,scale,zoom,
        point:(x,y)=>({x:(x-left)/scale,y:(y-top)/scale})};
    }
    function focus(factor,point=null) {
      zoom=clamp(factor,1,8);
      center=zoom===1 ? null : point;
    }
    function gesture(box,w,h,from,to,ratio) {
      const old=rect(box,w,h);
      const anchor=old.point(from.x,from.y);
      zoom=clamp(zoom*ratio,1,8);
      const scale=old.scale*zoom/old.zoom;
      focus(zoom,{x:anchor.x+(box.width/2-to.x)/scale, y:anchor.y+(box.height/2-to.y)/scale});
    }
    return {rect,gesture,focus};
  }

  function attach(canvas, change, tap) {
    const pointers=new Map();
    let origin=null, moved=false;
    function gesture() {
      const [a,b]=pointers.values();
      if (!b) return {...a,distance:1};
      return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(b.x-a.x,b.y-a.y))};
    }
    const point=e=>{
      const box=canvas.getBoundingClientRect();
      return {x:e.clientX-box.left,y:e.clientY-box.top};
    };
    canvas.addEventListener('pointerdown',e=>{
      if (e.button!==0 || pointers.size===2) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId,point(e));
      moved=pointers.size>1;
      origin=gesture();
    });
    canvas.addEventListener('pointermove',e=>{
      if (!pointers.has(e.pointerId)) return;
      const prev=gesture();
      pointers.set(e.pointerId,point(e));
      const next=gesture();
      if (!moved && Math.hypot(next.x-origin.x,next.y-origin.y)<5) return;
      moved=true;
      change(prev,next,next.distance/prev.distance);
    });
    function end(e) {
      if (!pointers.delete(e.pointerId)) return;
      if (e.type==='pointerup' && !moved) tap(point(e));
      moved=true;
    }
    for (const type of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(type,end);
    canvas.addEventListener('wheel',e=>{
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const p=point(e);
      change(p,p,Math.exp(-e.deltaY*0.005));
    },{passive:false});
  }
  const api={createView,attach};
  if(typeof module==='object' && module.exports) module.exports=api;
  else globalThis.ColonyViewer=api;
})();
