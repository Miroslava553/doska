import { curvePath, centerPath, decodePts, distSeg, inkUniform, rotPt, shapePolys } from './render.js';

// Trace the same centre lines that the renderer strokes. The join between
// fill and outline lies inside the ink, independent of the camera or DPR.
function centreLines(it) {
  if (it.cuts?.length || it.dash || it.kind === 'dash') return null;
  if (it.type === 'stroke') {
    if (!inkUniform(it)) return null;
    const points = [];
    const line = (x,y) => points.push([x,y]);
    const path = {
      moveTo:line, lineTo:line,
      quadraticCurveTo(cx,cy,x,y) {
        const [u,v] = points[points.length-1];
        // Midpoint deviation falls quadratically with the subdivision count.
        const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt(
          4*Math.hypot(u-2*cx+x,v-2*cy+y) / Math.max(.001,it.size)))));
        for (let i=1;i<=n;i++) {
          const t=i/n, a=1-t;
          line(a*a*u+2*a*t*cx+t*t*x, a*a*v+2*a*t*cy+t*t*y);
        }
      }
    };
    if (it.v === 2) curvePath(decodePts(it),path);
    else centerPath(decodePts(it),false,path);
    return [points];
  }
  if (it.type === 'ellipse') {
    const n = Math.min(4096,Math.max(48,Math.ceil(Math.PI*Math.sqrt(4*Math.max(it.w,it.h)/it.size))));
    const points = [];
    for (let i=0;i<n;i++) {
      const t=2*Math.PI*i/n;
      points.push(rotPt(it,it.w*(1+Math.cos(t))/2,it.h*(1+Math.sin(t))/2));
    }
    points.push(points[0]);
    return [points];
  }
  if (it.type === 'fig') return null; // complex decorations, hidden edges, labels
  return shapePolys(it).polys.map(p=>p.pts);
}

// Split at intersections, including crossings of a stroke with itself.
// Each directed edge belongs to one face. At its end, turn to the next
// outgoing edge in angular order so that the same face stays to the right.
function faces(edges, x, y) {
  const segments=[], nodes=new Map(), caps=[];
  function node(x,y) {
    const key=Math.round(x*1e6)+','+Math.round(y*1e6);
    if (!nodes.has(key)) nodes.set(key,{x,y,out:[]});
    return nodes.get(key);
  }
  for (const {it} of edges) {
    if (it.pts?.length>48000) return null;
    const lines=centreLines(it);
    if (!lines) return null;
    const s=it.s || 1, radius=it.size*s/2;
    for (const points of lines) {
      let a,first;
      for (const [px,py] of points) {
        const b=node(it.x-x+s*px,it.y-y+s*py);
        first ??= b;
        if (a && a!==b) {
          segments.push({a,b,it,radius,dx:b.x-a.x,dy:b.y-a.y,lo:Math.min(a.x,b.x),hi:Math.max(a.x,b.x),
            top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y),cuts:[[0,a],[1,b]]});
          if (segments.length>16000) return null;
        }
        a=b;
      }
      if (first!==a) caps.push({v:first,it,radius},{v:a,it,radius});
    }
  }
  segments.sort((a,b)=>a.lo-b.lo);
  let budget=400000, crossings=0;
  for (let i=0;i<segments.length;i++) {
    const a=segments[i];
    for (let j=i+1;j<segments.length && segments[j].lo<=a.hi;j++) {
      if (--budget<0) return null;
      const b=segments[j];
      if (a.top>b.bottom || b.top>a.bottom || a.a===b.a || a.a===b.b || a.b===b.a || a.b===b.b) continue;
      const det=a.dx*b.dy-a.dy*b.dx;
      if (!det) continue;
      const dx=b.a.x-a.a.x, dy=b.a.y-a.a.y;
      const t=(dx*b.dy-dy*b.dx)/det, u=(dx*a.dy-dy*a.dx)/det;
      if (t<0 || t>1 || u<0 || u>1) continue;
      if (++crossings>8000) return null;
      const v=node(a.a.x+t*a.dx,a.a.y+t*a.dy);
      a.cuts.push([t,v]); b.cuts.push([u,v]);
    }
  }
  for (const {cuts} of segments) {
    cuts.sort((p,q)=>p[0]-q[0]);
    for (let i=1;i<cuts.length;i++) {
      const a=cuts[i-1][1], b=cuts[i][1];
      if (a===b || a.out.some(e=>e.to===b)) continue;
      const f={to:b,angle:Math.atan2(b.y-a.y,b.x-a.x)};
      const r={to:a,angle:Math.atan2(a.y-b.y,a.x-b.x)};
      f.reverse=r; r.reverse=f;
      a.out.push(f); b.out.push(r);
    }
  }
  // Rounded endpoints may seal a compartment without crossing its centre
  // lines. Let the actual painted mask decide these ambiguous contacts.
  for (const {v,it,radius} of caps) {
    if (v.out.length!==1) continue;
    for (const seg of segments) {
      if (--budget<0) return null;
      const gap=radius+seg.radius;
      if (it===seg.it || v.x<seg.lo-gap || v.x>seg.hi+gap || v.y<seg.top-gap || v.y>seg.bottom+gap) continue;
      if (distSeg(v.x,v.y,seg.a.x,seg.a.y,seg.b.x,seg.b.y)<=gap) return null;
    }
  }
  for (const v of nodes.values()) {
    const rays=v.out.sort((a,b)=>a.angle-b.angle);
    rays.forEach((e,i)=>{ e.reverse.next=rays[(i+rays.length-1)%rays.length]; });
  }
  const loops=[];
  for (const v of nodes.values()) for (const first of v.out) {
    if (first.seen) continue;
    const ring=[];
    let e=first, area=0;
    do {
      e.seen=true;
      const a=e.reverse.to, b=e.to;
      ring.push(a);
      area+=a.x*b.y-b.x*a.y;
      e=e.next;
    } while (e!==first);
    if (Math.abs(area)>1e-10) loops.push({area,ring});
  }
  return loops;
}

function contains(ring,x,y) {
  let inside=false;
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const a=ring[i], b=ring[j];
    if ((a.y>y)!==(b.y>y) && x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x) inside=!inside;
  }
  return inside;
}

export function vectorRegion(edges,x,y) {
  const loops=faces(edges,x,y);
  if (!loops) return null;
  const outer=loops.filter(l=>l.area>0 && contains(l.ring,0,0)).sort((a,b)=>a.area-b.area)[0];
  if (!outer) return null;
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for (const p of outer.ring) {
    left=Math.min(left,p.x); right=Math.max(right,p.x);
    top=Math.min(top,p.y); bottom=Math.max(bottom,p.y);
  }
  // The exterior cycles of disconnected components inside this face are
  // holes. Deeper nested loops are already excluded by their parent.
  const rings=[outer.ring], border=new Set(outer.ring);
  let budget=1000000;
  for (const loop of loops.filter(l=>l.area<0).sort((a,b)=>a.area-b.area)) {
    const p=loop.ring[0];
    if (p.x<=left || p.x>=right || p.y<=top || p.y>=bottom || loop.ring.some(q=>border.has(q))) continue;
    if ((budget-=outer.ring.length)<0) return null;
    if (!contains(outer.ring,p.x,p.y)) continue;
    let nested=false;
    for (let i=1;i<rings.length;i++) {
      if ((budget-=rings[i].length)<0) return null;
      if (contains(rings[i],p.x,p.y)) {nested=true;break;}
    }
    if (!nested) rings.push(loop.ring);
  }
  return {type:'region', vector:true, x:x+left,y:y+top,s:1,w:right-left,h:bottom-top,
    rings:rings.map(r=>r.flatMap(p=>[p.x-left,p.y-top]))};
}
