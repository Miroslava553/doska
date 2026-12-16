import { SOLID_KINDS, solidView, drawSolid, solidAspect, convexHull } from './solid.js';
// Готовые фигуры в единичном квадрате [0..1]×[0..1] (y вниз). d — пунктир (невидимое ребро).
const L = (x1, y1, x2, y2, d = false) => ({ t: 'l', a: [x1, y1, x2, y2], d });
const E = (cx, cy, rx, ry, a0 = 0, a1 = Math.PI * 2, d = false) => ({ t: 'e', a: [cx, cy, rx, ry, a0, a1], d });
const AR = (x1, y1, x2, y2) => ({ t: 'ar', a: [x1, y1, x2, y2] });
const T = (x, y, s) => ({ t: 'txt', a: [x, y], s });
function regular(n) {
  const p = []; for (let k = 0; k < n; k++) { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; p.push([Math.cos(a), Math.sin(a)]); }
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return p.map(([x, y]) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)]);
}
function regularAspect(n) { const p = []; for (let k = 0; k < n; k++) { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; p.push([Math.cos(a), Math.sin(a)]); } const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); return (Math.max(...ys) - Math.min(...ys)) / (Math.max(...xs) - Math.min(...xs)); }
const poly = (pts, hidden = []) => pts.map((p, i) => { const q = pts[(i + 1) % pts.length]; return L(p[0], p[1], q[0], q[1], hidden.includes(i)); });

const DEG = Math.PI / 180;

// ---- сердце, звезда, домик ----
// Сердце: две полуокружности сверху и две прямые к нижнему острию, касательные к окружностям — без изломов.
// Строим в настоящих пропорциях (ширина 1, высота HEART_H), потом делим y на высоту.
const HEART_H = 0.9;
function heart() {
  const r = 0.25, cy = 0.25, P = [0.5, HEART_H];
  const tang = (cx) => { // внешняя точка касания прямой из острия к окружности
    const dx = P[0] - cx, dy = P[1] - cy, d = Math.hypot(dx, dy), phi = Math.atan2(dy, dx), al = Math.acos(r / d);
    return cx < 0.5 ? phi + al : phi - al;
  };
  const aL = tang(0.25), aR = tang(0.75);
  const pt = (cx, a) => [cx + r * Math.cos(a), (cy + r * Math.sin(a)) / HEART_H];
  const tl = pt(0.25, aL), tr = pt(0.75, aR), tip = [0.5, 1];
  return [
    E(0.25, cy / HEART_H, r, r / HEART_H, aL, Math.PI * 2), // левая половинка: от касания через верх к ложбинке
    E(0.75, cy / HEART_H, r, r / HEART_H, Math.PI, Math.PI * 2 + aR), // правая: от ложбинки через верх к касанию
    L(tr[0], tr[1], tip[0], tip[1]), L(tip[0], tip[1], tl[0], tl[1]),
  ];
}
function star(n = 5, k = 0.382) { // пятиконечная звезда: вершины через одну на большой и малой окружности
  const p = []; for (let i = 0; i < n * 2; i++) { const a = -Math.PI / 2 + (i * Math.PI) / n, R = i % 2 ? k : 1; p.push([R * Math.cos(a), R * Math.sin(a)]); }
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]); const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { pts: p.map(([x, y]) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)]), aspect: (y1 - y0) / (x1 - x0) };
}
const STAR = star();
// angle — ползунок угла в панели фигуры. get(it) → градусы; set(it, deg) → какие поля поменять.
// Для треугольников и ромба угол задаётся пропорцией рамки, у параллелограмма и трапеции — полем ang.
const bottomH = (it, h) => ({ h, y: it.y + (it.h - h) * (it.s || 1) }); // нижняя сторона остаётся на месте
const centerH = (it, h) => ({ h, y: it.y + ((it.h - h) / 2) * (it.s || 1) });
const capH = (it, h) => Math.max(4, Math.min(it.w * 20, h));
const parOff = (it) => (it.ang == null ? 0.28 * it.w : it.h / Math.tan(it.ang * DEG)); // сдвиг верхней стороны
// Синусоида и косинусоида: ломаная из коротких отрезков, per — сколько волн (периодов) в рамке. y вниз, поэтому минус.
const WAVE_SEG = 48;
function wave(per, ph) {
  const n = Math.max(12, Math.round(WAVE_SEG * per)), out = []; let px = 0, py = 0;
  for (let i = 0; i <= n; i++) {
    const x = i / n, y = 0.5 - 0.5 * Math.sin(2 * Math.PI * per * x + ph);
    if (i) out.push(L(px, py, x, y)); px = x; py = y;
  }
  return out;
}
// значок в меню: полторы волны в полосе посередине, иначе в квадрате она сжимается в букву W
const waveIcon = (ph) => wave(1.5, ph).map((p) => ({ ...p, a: [p.a[0], 0.2 + p.a[1] * 0.6, p.a[2], 0.2 + p.a[3] * 0.6] }));
export const WAVE_KINDS = new Set(['sine', 'cosine']);
export const FIGS = {
  // ---- планиметрия ----
  scalene: { name: 'Произвольный треугольник', g: 'plane', prims: poly([[0.32, 0], [1, 1], [0, 1]]) },
  triangle: { name: 'Равнобедренный треугольник', g: 'plane', prims: poly([[0.5, 0], [1, 1], [0, 1]]),
    angle: { label: 'Угол при вершине', min: 10, max: 170, get: (it) => 2 * Math.atan(it.w / 2 / it.h) / DEG, set: (it, d) => bottomH(it, capH(it, it.w / 2 / Math.tan((d * DEG) / 2))) } },
  eqtriangle: { name: 'Равносторонний треугольник', g: 'plane', aspect: Math.sqrt(3) / 2, prims: poly([[0.5, 0], [1, 1], [0, 1]]) },
  rtriangle: { name: 'Прямоугольный треугольник', g: 'plane', prims: poly([[0, 0], [1, 1], [0, 1]]), right: true,
    angle: { label: 'Острый угол', min: 5, max: 85, get: (it) => Math.atan(it.h / it.w) / DEG, set: (it, d) => bottomH(it, capH(it, it.w * Math.tan(d * DEG))) } },
  square: { name: 'Квадрат', g: 'plane', aspect: 1, prims: poly([[0, 0], [1, 0], [1, 1], [0, 1]]) },
  parallelogram: { name: 'Параллелограмм', g: 'plane', prims: poly([[0.28, 0], [1, 0], [0.72, 1], [0, 1]]),
    make: (it) => { if (it.ang == null) return null; const d = Math.min(0.95, parOff(it) / it.w); return poly([[d, 0], [1, 0], [1 - d, 1], [0, 1]]); },
    // нижняя сторона сохраняет длину, рамка расширяется под наклон
    angle: { label: 'Острый угол', min: 10, max: 90, get: (it) => Math.atan2(it.h, parOff(it)) / DEG,
      set: (it, d) => { const base = it.w - parOff(it); const off = it.h / Math.tan(d * DEG); return { ang: d, w: Math.max(4, base + off) }; } } },
  trapezoid: { name: 'Трапеция', g: 'plane', prims: poly([[0.25, 0], [0.75, 0], [1, 1], [0, 1]]),
    make: (it) => { if (it.ang == null) return null; const d = Math.min(0.48, it.h / Math.tan(it.ang * DEG) / it.w); return poly([[d, 0], [1 - d, 0], [1, 1], [0, 1]]); },
    // нижнее основание не меняется; если верхнее «схлопывается» — трапеция становится ниже
    angle: { label: 'Угол при основании', min: 10, max: 90, get: (it) => Math.atan2(it.h, it.w * (it.ang == null ? 0.25 : Math.min(0.48, it.h / Math.tan(it.ang * DEG) / it.w))) / DEG,
      set: (it, d) => { const t = Math.tan(d * DEG); const hMax = 0.48 * it.w * t; return it.h > hMax ? { ang: d, ...bottomH(it, Math.max(4, hMax)) } : { ang: d }; } } },
  rhombus: { name: 'Ромб', g: 'plane', prims: poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]),
    angle: { label: 'Угол ромба', min: 10, max: 170, get: (it) => 2 * Math.atan(it.h / it.w) / DEG, set: (it, d) => centerH(it, capH(it, it.w * Math.tan((d * DEG) / 2))) } },
  pentagon: { name: 'Правильный пятиугольник', g: 'plane', aspect: regularAspect(5), prims: poly(regular(5)) },
  hexagon: { name: 'Правильный шестиугольник', g: 'plane', aspect: Math.sqrt(3) / 2, prims: poly([[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]]) },
  inscribed: { name: 'Вписанная окружность', g: 'plane', aspect: Math.sqrt(3) / 2, prims: [...poly([[0.5, 0], [1, 0.866], [0, 0.866]]), E(0.5, 0.577, 0.289, 0.289)] },
  circumscribed: { name: 'Описанная окружность', g: 'plane', aspect: 1, prims: [...poly([[0.5, 0], [0.933, 0.75], [0.067, 0.75]]), E(0.5, 0.5, 0.5, 0.5)] },
  sine: { name: 'Синусоида', g: 'wave', prims: wave(2, 0), icon: waveIcon(0), make: (it) => (it.per ? wave(it.per, 0) : null) },
  cosine: { name: 'Косинусоида', g: 'wave', prims: wave(2, Math.PI / 2), icon: waveIcon(Math.PI / 2), make: (it) => (it.per ? wave(it.per, Math.PI / 2) : null) },
  heart: { name: 'Сердце', g: 'deco', aspect: HEART_H, prims: heart() },
  star: { name: 'Звезда', g: 'deco', aspect: STAR.aspect, prims: poly(STAR.pts) },
  house: { name: 'Домик', g: 'deco', aspect: 1, prims: [...poly([[0.5, 0], [1, 0.42], [1, 1], [0, 1], [0, 0.42]]), L(0, 0.42, 1, 0.42), L(0.4, 1, 0.4, 0.68), L(0.4, 0.68, 0.6, 0.68), L(0.6, 0.68, 0.6, 1)] },
  axes: { name: 'Оси координат', g: 'plane', prims: [AR(0, 0.5, 1, 0.5), AR(0.5, 1, 0.5, 0), T(0.97, 0.56, 'x'), T(0.53, 0.04, 'y'), T(0.46, 0.56, 'O')] },
  // ---- стереометрия (косоугольная проекция, невидимые рёбра пунктиром) ----
  cube: { name: 'Куб / параллелепипед', g: 'solid', prims: [
    L(0, 0.35, 0.65, 0.35), L(0.65, 0.35, 0.65, 1), L(0.65, 1, 0, 1), L(0, 1, 0, 0.35),
    L(0.35, 0, 1, 0), L(1, 0, 1, 0.65), L(0.35, 0.65, 1, 0.65, true), L(0.35, 0, 0.35, 0.65, true),
    L(0, 0.35, 0.35, 0), L(0.65, 0.35, 1, 0), L(0.65, 1, 1, 0.65), L(0, 1, 0.35, 0.65, true)] },
  tetra: { name: 'Треугольная пирамида', g: 'solid', prims: [
    L(0.45, 0, 0, 0.8), L(0.45, 0, 0.6, 1), L(0.45, 0, 1, 0.75), L(0, 0.8, 0.6, 1), L(0.6, 1, 1, 0.75), L(0, 0.8, 1, 0.75, true)] },
  pyramid: { name: 'Четырёхугольная пирамида', g: 'solid', prims: [
    L(0, 1, 0.7, 1), L(0.7, 1, 1, 0.72), L(1, 0.72, 0.3, 0.72, true), L(0.3, 0.72, 0, 1, true),
    L(0.5, 0, 0, 1), L(0.5, 0, 0.7, 1), L(0.5, 0, 1, 0.72), L(0.5, 0, 0.3, 0.72, true)] },
  rpyramid: { name: 'Прямоугольная пирамида (ребро ⟂ основанию)', g: 'solid', right: true, prims: [
    L(0, 1, 0.7, 1), L(0.7, 1, 1, 0.72), L(1, 0.72, 0.3, 0.72, true), L(0.3, 0.72, 0, 1, true),
    L(0, 0, 0, 1), L(0, 0, 0.7, 1), L(0, 0, 1, 0.72), L(0, 0, 0.3, 0.72, true)] },
  prism: { name: 'Треугольная призма', g: 'solid', prims: [
    L(0, 0.15, 0.55, 0.25), L(0.55, 0.25, 1, 0.1), L(1, 0.1, 0, 0.15),
    L(0, 0.9, 0.55, 1), L(0.55, 1, 1, 0.85), L(0, 0.9, 1, 0.85, true),
    L(0, 0.15, 0, 0.9), L(0.55, 0.25, 0.55, 1), L(1, 0.1, 1, 0.85)] },
  cylinder: { name: 'Цилиндр', g: 'solid', prims: [
    E(0.5, 0.12, 0.5, 0.12), E(0.5, 0.88, 0.5, 0.12, 0, Math.PI), E(0.5, 0.88, 0.5, 0.12, Math.PI, Math.PI * 2, true),
    L(0, 0.12, 0, 0.88), L(1, 0.12, 1, 0.88)] },
  cone: { name: 'Конус', g: 'solid', prims: [
    E(0.5, 0.88, 0.5, 0.12, 0, Math.PI), E(0.5, 0.88, 0.5, 0.12, Math.PI, Math.PI * 2, true),
    L(0.5, 0, 0, 0.88), L(0.5, 0, 1, 0.88), L(0.5, 0, 0.5, 0.88, true)] },
  sphere: { name: 'Шар', g: 'solid', aspect: 1, prims: [
    E(0.5, 0.5, 0.5, 0.5), E(0.5, 0.5, 0.5, 0.15, 0, Math.PI), E(0.5, 0.5, 0.5, 0.15, Math.PI, Math.PI * 2, true)] },
};

// Отрезки фигуры (для попадания курсором) в локальных координатах w×h
// примитивы фигуры с учётом её угла (если он задан)
export function figPrims(it) {
  const f = FIGS[it.kind]; if (!f) return [];
  const P = (f.make && f.make(it)) || f.prims;
  if (!it.flip) return P;
  // отражение слева направо (кнопка «Отразить»)
  return P.map((p) => p.t === 'e' ? { ...p, a: [1 - p.a[0], p.a[1], p.a[2], p.a[3], Math.PI - p.a[5], Math.PI - p.a[4]] }
    : p.t === 'txt' ? p : { ...p, a: [1 - p.a[0], p.a[1], 1 - p.a[2], p.a[3]] });
}
// значок прямого угла: в левом нижнем углу, у отражённой фигуры — в правом
export const rightMarkPts = (it, w, h) => { const m = Math.min(w, h) * 0.1; return it.flip ? [[w, h - m], [w - m, h - m], [w - m, h]] : [[0, h - m], [m, h - m], [m, h]]; };
export function figSegments(it) {
  const f = FIGS[it.kind]; if (!f) return [];
  if (SOLID_KINDS.has(it.kind)) { const segs = []; for (const l of solidView(it).lines) for (let i = 1; i < l.pts.length; i++) segs.push([...l.pts[i - 1], ...l.pts[i]]); return segs; }
  const { w, h } = it;
  const segs = [];
  for (const p of figPrims(it)) {
    if (p.t === 'l' || p.t === 'ar') segs.push([p.a[0] * w, p.a[1] * h, p.a[2] * w, p.a[3] * h]);
    else if (p.t === 'e') {
      const [cx, cy, rx, ry, a0, a1] = p.a; const n = 32; let px, py;
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / n; const x = (cx + rx * Math.cos(a)) * w, y = (cy + ry * Math.sin(a)) * h;
        if (i) segs.push([px, py, x, y]); px = x; py = y;
      }
    }
  }
  return segs;
}

// ---------- заливка ----------
// Закрасить можно плоские фигуры (замкнутые контуры из их линий и окружности) и тела (по силуэту).
// Оси и волны не замкнуты, у них заливки нет.
export const figFillable = (it) => { const f = FIGS[it.kind]; return !!f && (SOLID_KINDS.has(it.kind) || ((f.g === 'plane' || f.g === 'deco') && it.kind !== 'axes')); };
const area2 = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return a; };
export function figFillPath(it) {
  if (!figFillable(it) || typeof Path2D === 'undefined') return null;
  const P = new Path2D();
  // все контуры обходим в одну сторону: тогда пересечение (круг внутри треугольника) закрашивается один раз, без дырки
  const addPoly = (pts) => { if (pts.length < 3) return; if (area2(pts) < 0) pts = pts.slice().reverse(); P.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) P.lineTo(pts[i][0], pts[i][1]); P.closePath(); };
  if (SOLID_KINDS.has(it.kind)) { addPoly(convexHull(solidView(it).lines.flatMap((l) => l.pts))); return P; }
  const { w, h } = it, key = (x, y) => Math.round(x * 100) + ',' + Math.round(y * 100); // концы считаем совпавшими с точностью до сотой пикселя
  const segs = [];
  for (const p of figPrims(it)) {
    if (p.t === 'l') segs.push([p.a[0] * w, p.a[1] * h, p.a[2] * w, p.a[3] * h]);
    else if (p.t === 'e' && Math.abs(p.a[5] - p.a[4]) >= Math.PI * 2 - 1e-6) {
      const [cx, cy, rx, ry] = p.a; P.moveTo(cx * w + Math.abs(rx * w), cy * h); P.ellipse(cx * w, cy * h, Math.abs(rx * w), Math.abs(ry * h), 0, 0, Math.PI * 2);
    } else if (p.t === 'e') { // дуга (половинки сердца): мелкими отрезками, чтобы сцепилась с прямыми в один контур
      const [cx, cy, rx, ry, a0, a1] = p.a, n = 32; let px = (cx + rx * Math.cos(a0)) * w, py = (cy + ry * Math.sin(a0)) * h;
      for (let i = 1; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n, qx = (cx + rx * Math.cos(a)) * w, qy = (cy + ry * Math.sin(a)) * h; segs.push([px, py, qx, qy]); px = qx; py = qy; }
    }
  }
  // отрезки сцепляем конец к началу; что замкнулось — контур
  const used = new Array(segs.length).fill(false);
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue; used[i] = true;
    const loop = [[segs[i][0], segs[i][1]], [segs[i][2], segs[i][3]]]; const start = key(segs[i][0], segs[i][1]);
    for (let guard = 0; guard < segs.length; guard++) {
      const [lx, ly] = loop[loop.length - 1]; if (key(lx, ly) === start) break;
      const j = segs.findIndex((q, k) => !used[k] && (key(q[0], q[1]) === key(lx, ly) || key(q[2], q[3]) === key(lx, ly)));
      if (j < 0) break; used[j] = true; const q = segs[j];
      loop.push(key(q[0], q[1]) === key(lx, ly) ? [q[2], q[3]] : [q[0], q[1]]);
    }
    const e = loop[loop.length - 1];
    if (loop.length > 3 && key(e[0], e[1]) === start) addPoly(loop.slice(0, -1));
  }
  return P;
}
function paintFigFill(ctx, it) {
  const fp = it.fill && figFillPath(it); if (!fp) return;
  ctx.save(); ctx.fillStyle = it.fillColor || it.color; ctx.globalAlpha *= it.fo ?? 0.22; ctx.fill(fp);
  if (it.faceShading && SOLID_KINDS.has(it.kind)) {
    ctx.clip(fp);
    if (it.kind === 'sphere') {
      ctx.scale(it.w, it.h);
      const g = ctx.createRadialGradient(.3,.25,.02,.4,.4,.64);
      g.addColorStop(0,'#ffffff70'); g.addColorStop(.45,'#00000000'); g.addColorStop(1,'#00000080');
      ctx.fillStyle = g; ctx.fillRect(0,0,1,1);
    } else {
      const {P, shadows} = solidView(it), opacity = ctx.globalAlpha;
      ctx.fillStyle = '#000';
      for (const {face,alpha} of shadows) {
        ctx.beginPath();
        for (const i of face) ctx.lineTo(...P[i]);
        ctx.globalAlpha = opacity * alpha; ctx.fill();
      }
    }
  }
  ctx.restore();
}
export function drawFig(ctx, it) {
  const f = FIGS[it.kind]; if (!f) return;
  paintFigFill(ctx, it);
  if (SOLID_KINDS.has(it.kind)) { drawSolid(ctx, it); return; } // стереометрия — по трёхмерной модели
  const { w, h } = it;
  const dash = [Math.max(4, it.size * 3), Math.max(3, it.size * 2.5)];
  ctx.lineWidth = it.size;
  for (const p of figPrims(it)) {
    ctx.setLineDash(p.d ? dash : []);
    if (p.t === 'l' || p.t === 'ar') {
      const [x1, y1, x2, y2] = [p.a[0] * w, p.a[1] * h, p.a[2] * w, p.a[3] * h];
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      if (p.t === 'ar') {
        const a = Math.atan2(y2 - y1, x2 - x1), Lh = Math.max(10, it.size * 4);
        ctx.setLineDash([]); ctx.beginPath();
        ctx.moveTo(x2 - Lh * Math.cos(a - 0.4), y2 - Lh * Math.sin(a - 0.4)); ctx.lineTo(x2, y2); ctx.lineTo(x2 - Lh * Math.cos(a + 0.4), y2 - Lh * Math.sin(a + 0.4)); ctx.stroke();
      }
    } else if (p.t === 'e') {
      const [cx, cy, rx, ry, a0, a1] = p.a;
      ctx.beginPath(); ctx.ellipse(cx * w, cy * h, Math.abs(rx * w), Math.abs(ry * h), 0, a0, a1); ctx.stroke();
    } else if (p.t === 'txt') {
      ctx.font = `italic ${Math.max(12, Math.min(w, h) * 0.07)}px "Times New Roman", serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(p.s, p.a[0] * w, p.a[1] * h); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    }
  }
  ctx.setLineDash([]);
  if (f.right) { // значок прямого угла
    const q = rightMarkPts(it, w, h); ctx.lineWidth = Math.max(1, it.size * 0.7);
    ctx.beginPath(); ctx.moveTo(...q[0]); ctx.lineTo(...q[1]); ctx.lineTo(...q[2]); ctx.stroke();
  }
}

// Иконка 24×24 из тех же примитивов
export function figIcon(kind) {
  const f = FIGS[kind]; const P = (u) => (3 + u * 18).toFixed(2);
  let s = '';
  for (const p of f.icon || f.prims) {
    const da = p.d ? ' stroke-dasharray="2 1.8"' : '';
    if (p.t === 'l' || p.t === 'ar') s += `<path d="M${P(p.a[0])} ${P(p.a[1])}L${P(p.a[2])} ${P(p.a[3])}"${da}/>`;
    else if (p.t === 'e') {
      const [cx, cy, rx, ry, a0, a1] = p.a;
      if (a1 - a0 >= Math.PI * 2 - 1e-6) s += `<ellipse cx="${P(cx)}" cy="${P(cy)}" rx="${(rx * 18).toFixed(2)}" ry="${(ry * 18).toFixed(2)}"${da}/>`;
      else {
        const x0 = 3 + (cx + rx * Math.cos(a0)) * 18, y0 = 3 + (cy + ry * Math.sin(a0)) * 18, x1 = 3 + (cx + rx * Math.cos(a1)) * 18, y1 = 3 + (cy + ry * Math.sin(a1)) * 18;
        s += `<path d="M${x0.toFixed(2)} ${y0.toFixed(2)}A${(rx * 18).toFixed(2)} ${(ry * 18).toFixed(2)} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}"${da}/>`;
      }
    }
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${s}</svg>`;
}

for (const k of SOLID_KINDS) if (FIGS[k]) FIGS[k].aspect = solidAspect(k);
