import assert from 'node:assert/strict';

// Record curve vertices from the actual canvas renderer at 40 pixels per unit.
globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };
const { drawItem } = await import('../src/render.js');
function curve(expr) {
  const points = [];
  function record(x, y) {
    if (this.strokeStyle === '#1971c2') points.push([x / 40 - 6, 4.5 - y / 40]);
  }
  const ctx = new Proxy({ measureText: () => ({width: 8}), moveTo: record, lineTo: record },
    { get: (target, key) => key in target ? target[key] : () => {} });
  drawItem(ctx, { type: 'graph', id: 'g', gv: 2, x: 0, y: 0, s: 1, w: 480, h: 360,
    xmin: -6, xmax: 6, ymin: -4.5, ymax: 4.5, expr }, null, 1);
  return points;
}
const tangent = curve('x=tg(y)');
for (const [x, y] of tangent) {
  const principal = Math.atan(x);
  const branch = Math.round((y - principal) / Math.PI);
  assert.ok(Math.abs(y - principal - branch * Math.PI) < 0.003, JSON.stringify([x, y]));
}
for (const crossing of [-Math.PI, 0, Math.PI]) {
  assert.ok(tangent.some(([x, y]) => Math.abs(x) < 0.1 && Math.abs(y - crossing) < 0.1));
}
for (const [name, fn] of [['arctg', Math.atan], ['arcsin', Math.asin],
  ['arccos', Math.acos], ['arcctg', x => Math.atan2(1, x)]]) {
  const points = curve(name + '(x)');
  assert.ok(points.length > 50);
  for (const [x, y] of points) assert.ok(Math.abs(y - fn(x)) < 1e-6);
}
console.log('Inverse graphs and periodic tangent branches passed');
