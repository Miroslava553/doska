// Native touch scrolling stays in charge for fingers. For a stylus, opt the
// field under the pen out of browser panning before contact (pointerover).
export function enablePenScrolling() {
  const surfaces = '.bar, .pop, .panel, .dialog, .am-back, .mat, .gmenu, .symbar, .tpl-list, .rel, .blist, .bf-row';
  const controls = 'input, textarea, select, [contenteditable=true], canvas, .panel-title, .bs-grip, [draggable=true]';
  let armed = [], drag = null, frame = 0, suppressedId = null;

  function scrollFields(target) {
    if (!target.closest?.(surfaces) || target.closest(controls)) return [];
    const fields = [];
    for (let node = target; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      const x = node.scrollWidth > node.clientWidth + 1 && /^(auto|scroll)$/.test(style.overflowX);
      const y = node.scrollHeight > node.clientHeight + 1 && /^(auto|scroll)$/.test(style.overflowY);
      if (x || y) fields.push({node, x, y});
    }
    return fields;
  }
  function arm(fields) {
    for (const f of armed) f.node.classList.remove('pen-scroll');
    armed = fields;
    for (const f of fields) f.node.classList.add('pen-scroll');
  }
  function stopMotion() { cancelAnimationFrame(frame); frame = 0; }
  function coast(node, prop, velocity) {
    let position = node[prop], last = performance.now();
    const step = now => {
      const dt = Math.min(now - last, 48); last = now;
      position += velocity * dt;
      node[prop] = position;
      velocity *= Math.exp(-dt / 180);
      if (node.isConnected && Math.abs(velocity) > .035 && Math.abs(node[prop] - position) < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  window.addEventListener('pointerover', e => {
    if (!drag) arm(e.pointerType === 'pen' ? scrollFields(e.target) : []);
  }, true);
  window.addEventListener('pointerdown', e => {
    stopMotion(); suppressedId = null;
    if (e.pointerType !== 'pen' || e.button !== 0 || !e.isPrimary) return;
    arm(scrollFields(e.target));
    if (armed.length) drag = { id: e.pointerId, fields: armed, target: e.target, x: e.clientX, y: e.clientY, time: e.timeStamp, velocity: 0 };
  }, true);
  window.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId || !e.buttons) return;
    const dx = drag.x - e.clientX, dy = drag.y - e.clientY;
    if (!drag.node) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      if (horizontal && drag.target.closest('.mat-tile')) { drag = null; return; }
      const field = drag.fields.find(f => horizontal ? f.x : f.y);
      if (!field) return;
      drag.node = field.node;
      drag.prop = horizontal ? 'scrollLeft' : 'scrollTop';
      drag.target.dispatchEvent(new Event('penscrollstart', { bubbles:true }));
      drag.node.setPointerCapture(e.pointerId);
      suppressedId = e.pointerId;
    }
    const delta = drag.prop === 'scrollLeft' ? dx : dy;
    drag.node[drag.prop] += delta;
    const dt = Math.max(4, e.timeStamp - drag.time);
    const speed = Math.max(-3, Math.min(3, delta / dt));
    drag.velocity = .4 * drag.velocity + .6 * speed;
    drag.time = e.timeStamp; drag.x = e.clientX; drag.y = e.clientY;
    e.preventDefault(); e.stopImmediatePropagation();
  }, {capture:true, passive:false});
  function finish(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const swipe = drag; drag = null;
    if (!swipe.node) return;
    if (swipe.node.hasPointerCapture(e.pointerId)) swipe.node.releasePointerCapture(e.pointerId);
    e.stopImmediatePropagation();
    if (e.type === 'pointerup' && e.timeStamp - swipe.time < 100 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      coast(swipe.node, swipe.prop, swipe.velocity);
    }
  }
  window.addEventListener('pointerup', finish, true);
  window.addEventListener('pointercancel', finish, true);
  window.addEventListener('lostpointercapture', e => {
    if (drag?.node === e.target && drag.id === e.pointerId) finish(e);
  }, true);
  window.addEventListener('click', e => {
    if (suppressedId !== null && e.isTrusted && e.detail && (e.pointerId === suppressedId || !e.pointerType)) {
      e.preventDefault(); e.stopImmediatePropagation(); suppressedId = null;
    }
  }, true);
  window.addEventListener('wheel', stopMotion, {capture:true, passive:true});
  window.addEventListener('blur', () => { stopMotion(); drag = null; arm([]); });
}
