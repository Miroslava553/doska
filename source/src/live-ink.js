// Coordinates have absolute point offsets within one revision of a stroke. Two
// transports may deliver the same range, or the later range may arrive first.
// Keep separate paths across gaps until the missing points arrive.
export function insertInk(runs, start, flat) {
  const end = start + flat.length / 3;
  const i = runs.findIndex(r => r.start + r.points.length >= start);
  const pos = i < 0 ? runs.length : i;
  let run = runs[pos];
  if (run && run.start <= start && run.start + run.points.length >= end) return false;
  if (!run || run.start > start) {
    run = { start, points: [] };
    runs.splice(pos, 0, run);
  }
  for (let k = (run.start + run.points.length - start) * 3; k < flat.length; k += 3) {
    run.points.push([flat[k], flat[k + 1], flat[k + 2]]);
  }
  while (runs[pos + 1] && runs[pos + 1].start <= run.start + run.points.length) {
    const next = runs[pos + 1];
    for (let k = run.start + run.points.length - next.start; k < next.points.length; k++) run.points.push(next.points[k]);
    runs.splice(pos + 1, 1);
  }
  return true;
}
