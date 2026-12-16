import { drawItem, worldBox, ERASABLE_SHAPES } from './render.js';
import { vectorRegion } from './fill-contours.js';

// Only sample ink. The grid, paper, photographs and other people's cursors
// are never boundaries. A flood reaching the scratch canvas edge is not closed.
export function findRegion(items, x, y) {
  const edges = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const it of items) {
    if (it.type !== 'stroke' && !ERASABLE_SHAPES.has(it.type)) continue;
    const box = worldBox(it);
    edges.push({it, box});
    left = Math.min(left, box[0]); top = Math.min(top, box[1]);
    right = Math.max(right, box[2]); bottom = Math.max(bottom, box[3]);
  }
  if (x <= left || x >= right || y <= top || y >= bottom) return null;
  const reach = Math.max(x-left, right-x, y-top, bottom-y);
  // Limit intersection work to the neighbourhood of the click, not the
  // viewport. Never accept a face until all its internal contours are known.
  for (let radius=128;Number.isFinite(radius);radius*=4) {
    const near=edges.filter(({box:[l,t,r,b]})=>l<=x+radius && t<=y+radius && r>=x-radius && b>=y-radius);
    const face=vectorRegion(near,x,y);
    if (face && (near.length===edges.length || (face.x>=x-radius && face.y>=y-radius &&
      face.x+face.w<=x+radius && face.y+face.h<=y+radius))) return face;
    if (near.length===edges.length || radius>=reach || near.length>1000) break;
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Ink-only fallback for cuts, pressure and touching caps. Choose resolution
  // in board units, not screen pixels. Leave room for antialiasing on each side.
  for (let radius = 128, pass = 0; pass < 6; pass++, radius *= 4) {
    const l = Math.max(x-radius, left), t = Math.max(y-radius, top);
    const r = Math.min(x+radius, right), b = Math.min(y+radius, bottom);
    const near=edges.filter(({box})=>box[0]<=r && box[2]>=l && box[1]<=b && box[3]>=t);
    if (!near.length) continue;
    const thickness=near.reduce((min,{it})=>Math.min(min,(it.size||1)*(it.s||1)),Infinity);
    const scale = Math.min(Math.max(2, 6/thickness), 1600 / Math.max(r-l,b-t));
    const w = canvas.width = Math.ceil((r-l)*scale) + 6;
    const h = canvas.height = Math.ceil((b-t)*scale) + 6;
    ctx.setTransform(scale, 0, 0, scale, 3-l*scale, 3-t*scale);
    for (const {it} of near) {
      drawItem(ctx, it.fill ? {...it, fill:false} : it, null, scale);
    }
    const pixels = ctx.getImageData(0,0,w,h).data;
    const start = Math.floor((y-t)*scale+3)*w + Math.floor((x-l)*scale+3);
    const result = outline(pixels,w,h,start);
    if (result === false) return null; // clicked on ink or excessively complex
    if (result) {
      const {x0,y0,x1,y1,rings} = result;
      return {type:'region', overlap:Math.min(1.45,thickness*scale*.48),
        x:l+(x0-3)/scale, y:t+(y0-3)/scale, s:1/scale,
        w:x1-x0+1, h:y1-y0+1, rings};
    }
    if (radius >= reach) break;
  }
  return null;
}

// Four-connected flood, then walk oriented cell edges. Store only turns,
// including inner loops, so the editable object contains no bitmap.
function outline(pixels,w,h,start) {
  const inside = new Uint8Array(w*h), queue = new Uint32Array(w*h);
  let count = 0, x0=w, y0=h, x1=0, y1=0;
  function visit(i) {
    if (!inside[i] && pixels[i*4+3] < 32) { inside[i]=1; queue[count++]=i; }
  }
  visit(start);
  if (!count) return false;
  for (let k=0; k<count; k++) {
    const i=queue[k], x=i%w, y=(i/w)|0;
    if (!x || !y || x===w-1 || y===h-1) return null;
    x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
    visit(i-1); visit(i+1); visit(i-w); visit(i+w);
  }
  // Directions E,S,W,N. Keep the filled cells to the right, and mark
  // traversed east-facing edges so each loop is emitted just once.
  const rings=[], step=[1,w,-1,-w], right=[0,-1,-w-1,-w];
  let turns=0;
  for (let k=0; k<count; k++) {
    const start=queue[k];
    if (inside[start]===2 || inside[start-w]) continue;
    let v=start, d=0;
    const ring=[];
    do {
      if (!d) inside[v]=2;
      v+=step[d];
      const next = !inside[v+right[d]] ? (d+1)%4 :
        inside[v+right[(d+3)%4]] ? (d+3)%4 : d;
      if (next!==d) {
        if (++turns > 32000) return false;
        ring.push(v%w-x0, ((v/w)|0)-y0);
      }
      d=next;
    } while (v!==start || d!==0);
    rings.push(ring);
  }
  return {x0,y0,x1,y1,rings};
}
