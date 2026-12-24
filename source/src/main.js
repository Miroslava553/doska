import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { Hub, ManualConnect } from './sync.js';
import {
  decodePts, encodePts, strokeOptions, outlinePath, paintInk, localBox, worldBox, geomWorldBox, itemTransform, hitItem, distSeg,
  drawItem, drawBackground, setAsyncLoad, setShadePeek, fitShade, texImage, getImage, FONT, GRID, shapePolys, ERASABLE_SHAPES, rotOf, rotCenter, bakeShape, SCALE_BAKED,
  CUTTABLE, inCuts, scaleCuts, rotPt,
  graphRows, graphPars, graphView, graphPick, graphPois, fmtCoord, GRAPH_COLORS, FILL_ALPHA, MARKER_ALPHA,
} from './render.js';
import { SOLID_KINDS, prepared, reproject, moveVertex, viewOf, solidHandles, solidEdges, regularSolid } from './solid.js';
import { insertInk } from './live-ink.js';
import { findRegion } from './bucket.js';
import { enablePenScrolling } from './pen-scroll.js';
import { StrokeBuilder, oneEuro } from './pen.js';
import { penCursor, eraserCursor, rotateCursor, selectCursor, resizeCursor, moveCursor, vertexCursor } from './cursors.js';
import { mountHome } from './home.js';
import { ICONS } from './icons.js';
import { releaseFor } from './changelog.js';
import { FIGS, figIcon, figPrims, WAVE_KINDS, figFillable } from './figs.js';
// что можно закрасить: прямоугольник, эллипс, замкнутый многоугольник, плоские фигуры и тела из меню фигур
const fillableItem = (i) => i.type === 'rect' || i.type === 'ellipse' || (i.type === 'poly' && i.closed) || (i.type === 'fig' && figFillable(i));
const isFilled = (i) => !!i.fill && fillableItem(i);
import { SERVER, api, pushBoard, boardSync } from './cloud.js';
import { librarySync, selectLibrary } from './library.js';
import { ACCOUNTS, account, isPro, openPro, openLogin, requirePro, proTag, accountControls, onAccount, inCloud, ownedBoards, PLAN } from './account.js';
import { materialsPanel } from './materials.js';
import { versionHistory, forgetHistory } from './history.js';
import { saveTemplate, listTemplates, loadTemplate, deleteTemplate } from './templates.js';

// ============ утилиты ============
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtNum = (v) => String(+(+v).toPrecision(10)).replace('.', ',');
const LS = {
  get(k, d) { try { const v = localStorage.getItem('doska:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('doska:' + k, JSON.stringify(v)); } catch {} },
};
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function newRoomCode() {
  const r = crypto.getRandomValues(new Uint8Array(12));
  const s = [...r].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}
function normalizeCode(s) {
  s = (s || '').trim();
  const m = s.match(/[#&]r=([a-z0-9-]+)/i); if (m) s = m[1];
  s = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s.length !== 12) return null;
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}

const COLORS = ['#1e1e1e', '#1971c2', '#e03131', '#2f9e44', '#f08c00', '#9c36b5', '#fab005', '#ffffff'];
const MARKER_COLORS = ['#202332', '#087cff', '#ff264e', '#00c66c', '#ff7708', '#a337fc', '#ffda00', '#ffffff'];
const paletteFor = tool => tool === 'hl' ? MARKER_COLORS : COLORS;
const COLOR_NAMES = ['Чёрный', 'Синий', 'Красный', 'Зелёный', 'Оранжевый', 'Фиолетовый', 'Жёлтый', 'Белый'];
// Толщина: ползунок + готовые значения
const SIZE_CFG = {
// Ползунок идёт по «логарифму»: тонкие значения подбираются так же точно, как раньше, а наверху хватает места для очень толстых
  pen: { min: 0.5, max: 60, step: 0.5, presets: [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 14, 20, 30], def: 3.5, name: 'Толщина' },
  hl: { min: 4, max: 160, step: 1, presets: [6, 10, 14, 20, 28, 36, 48, 72, 100], def: 20, name: 'Толщина маркера' },
  eraser: { min: 4, max: 300, step: 1, presets: [8, 12, 20, 28, 40, 56, 80, 120, 200], def: 28, name: 'Размер ластика' },
  shape: { min: 0.5, max: 60, step: 0.5, presets: [1, 2, 3, 4, 6, 8, 12, 20, 30], def: 3.5, name: 'Толщина фигур' },
  text: { min: 10, max: 200, step: 1, presets: [14, 18, 22, 28, 36, 48, 64, 96, 128], def: 28, name: 'Размер текста' },
};
// Масштаб: от 2% до 1200%. «Показать всё» может отдалить и дальше, если лист больше: тогда нижний предел — текущий масштаб.
const ZMIN = 0.02, ZMAX = 12;
// шаги кнопок «−/+» и колеса мыши с Ctrl: внизу мельче (каждый шаг заметен одинаково), от 50% до 400% — по 10%, выше — по 25%
const ZSTEPS = (() => { const a = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45]; for (let v = 50; v < 400; v += 10) a.push(v); for (let v = 400; v <= 1200; v += 25) a.push(v); return a; })();
const OLD_SIZES = { pen: [2, 3.5, 6], hl: [12, 20, 32], eraser: [12, 28, 56], text: [20, 28, 40] };
const LINE_TOOLS = new Set(['line', 'dline', 'arrow', 'darrow', 'arrow2', 'arrowin']);
// стрелки: обычная, пунктирная, двусторонняя (двояковыпуклая линза), с обратными концами (двояковогнутая линза)
const ARROW_KINDS = { arrow: {}, darrow: { dash: true }, arrow2: { heads: 'both' }, arrowin: { heads: 'in' } };
const TOOLS = [
  { id: 'select', key: 'V', name: 'Выделение', hint: 'V ещё раз — лассо' },
  { id: 'hand', key: 'H', name: 'Рука', hint: 'или удерживайте Пробел' },
  { id: 'pen', key: 'P', name: 'Перо', hint: 'Shift — прямая линия' },
  { id: 'dpen', key: 'D', name: 'Пунктирная ручка', hint: 'для невидимых линий, построений и траекторий; Shift — прямая' },
  { id: 'hl', key: 'M', name: 'Маркер' },
  { id: 'eraser', key: 'E', name: 'Ластик', hint: 'E ещё раз — точный/целиком' },
  { id: 'bucket', key: 'B', name: 'Заливка', hint: 'Нажмите внутри замкнутого контура' },
  { sep: true },
  { id: 'line', key: 'L', name: 'Линия', hint: 'L ещё раз — пунктирная; Shift — шаг 15°' },
  { id: 'dline', key: 'L L', name: 'Пунктирная линия', hint: 'Shift — шаг 15°' },
  { id: 'arrow', key: 'A', name: 'Стрелка / вектор' },
  { id: 'darrow', key: '', name: 'Пунктирная стрелка' },
  { id: 'arrow2', key: '', name: 'Двусторонняя стрелка (двояковыпуклая линза)' },
  { id: 'arrowin', key: '', name: 'Двояковогнутая линза' },
  { id: 'rect', key: 'R', name: 'Прямоугольник', hint: 'Shift — квадрат' },
  { id: 'ellipse', key: 'O', name: 'Эллипс', hint: 'Shift — круг' },
  { id: 'circle', key: 'C', name: 'Окружность от центра', hint: 'как циркуль' },
  { id: 'poly', key: 'Y', name: 'Многоугольник по точкам', hint: 'щелчки по вершинам; замкнуть — щелчок в первую точку, закончить ломаную — Enter или двойной щелчок' },
  { sep: true },
  { id: 'text', key: 'T', name: 'Текст' },
  { id: 'tex', key: 'F', name: 'Формула' },
  { id: 'graph', key: 'G', name: 'График функции' },
  { id: 'note', key: '', name: 'Стикер' }, // стикеры убраны из панели; старые на досках по-прежнему видны и правятся
  { id: 'image', key: 'I', name: 'Картинка или PDF' },
  { id: 'laser', key: 'U', name: 'Указка', hint: 'Наведите, чтобы показать место. Нажмите и ведите, чтобы оставить светящийся след. U / Г — включить или вернуть прежний инструмент.' },
];
for (const [k, f] of Object.entries(FIGS)) TOOLS.push({ id: 'fig:' + k, name: f.name, fig: k, g: f.g, hidden: true });

// ============ настройки пользователя ============
const prefs = Object.assign({
  name: '', color: COLORS[Math.floor(Math.random() * 6) + 1],
  penColor: '#1e1e1e', hlColor: MARKER_COLORS[6], size: {},
  gamma: 1, thin: 0.45, steady: 0.6, wheel: 'scroll', eraserPrecise: false, lasso: false,
  recentColors: ['#1e1e1e', '#1971c2', '#e03131', '#2f9e44'],
}, LS.get('prefs', {}));
if (prefs.wheel === 'auto') prefs.wheel = 'scroll';
if (COLORS.includes(prefs.hlColor)) prefs.hlColor = MARKER_COLORS[COLORS.indexOf(prefs.hlColor)];
prefs.panelScale = clamp(Number(prefs.panelScale) || 100, 75, 175);
document.documentElement.style.setProperty('--panel-scale', prefs.panelScale / 100);
for (const k of Object.keys(SIZE_CFG)) {
  if (k === 'shape') continue; // у фигур своя толщина появляется, только если её выбрали; иначе — как у ручки
  if (!(prefs.size[k] > 0)) prefs.size[k] = prefs.sizeIdx && prefs.sizeIdx[k] != null ? OLD_SIZES[k][prefs.sizeIdx[k]] : SIZE_CFG[k].def;
}
const sz = (k) => (k === 'shape' ? (prefs.shapeSize > 0 ? prefs.shapeSize : prefs.size.pen) : prefs.size[k]);
const savePrefs = () => LS.set('prefs', prefs);
if (!(prefs.shapeSize > 0)) { prefs.shapeSize = prefs.size.pen; savePrefs(); } // у фигур своя толщина, ручка на неё больше не влияет
if (!prefs.v9) { prefs.steady = Math.max(prefs.steady ?? 0, 0.85); prefs.v9 = 1; savePrefs(); }
const me = { id: uid(), get name() { return prefs.name || 'Без имени'; }, get color() { return prefs.color; } };

// ============ свои диалоги вместо системных prompt/confirm ============
function uiDialog({ title, text, input, validate, value = '', placeholder = '', maxlength = 60, ok = 'Готово', cancel = 'Отмена', danger = false, readonlyText = null, icon = null, extra = null }) {
  return new Promise((resolve) => {
    const inp = input ? el('input', { class: 'inp', value, placeholder, maxlength }) : null;
    const ro = readonlyText != null ? el('textarea', { class: 'inp mono small', rows: 3, readonly: true }, readonlyText) : null;
    let okBtn;
    const warning = validate ? el('div', {class:'folder-warning',role:'alert'}) : null;
    const check = () => {
      if (!validate) return true;
      const name = inp.value.trim();
      warning.textContent = validate(name);
      okBtn.disabled = !name || !!warning.textContent;
      return !okBtn.disabled;
    };
    const confirmInput = () => { if (check()) done(inp ? inp.value.trim() : true); };
    const done = (v) => { m.remove(); document.querySelector('.why-pop')?.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => {
      const wp = document.querySelector('.why-pop');
      if (e.key === 'Escape' && wp) { e.preventDefault(); e.stopImmediatePropagation(); wp.remove(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(null); }
      else if (e.key === 'Enter' && !e.isComposing && document.activeElement !== ro && !e.target.closest?.('button')) { e.preventDefault(); e.stopImmediatePropagation(); confirmInput(); }
    };
    const m = el('div', { class: 'modal', onpointerdown: (e) => { if (e.target === m) done(null); } },
      el('div', { class: 'panel dialog small-dialog' + (icon ? ' with-icon' : '') },
        icon ? el('div', { class: 'dlg-icon' + (danger ? ' danger' : ''), html: ICONS[icon] || '' }) : null,
        el('div', { class: 'dialog-h' }, el('b', {}, title)),
        text ? el('div', { class: 'muted' }, text) : null, extra, inp, warning, ro,
        el('div', { class: 'row end' },
          cancel ? el('button', { class: 'btn', onclick: () => done(null) }, cancel) : null,
          okBtn = el('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: confirmInput }, ok))));
    if (validate) {
      inp.setAttribute('aria-label', 'Название папки');
      inp.addEventListener('input',check);
      check();
    }
    window.addEventListener('keydown', onKey, true);
    document.body.append(m);
    setTimeout(() => { if (inp) { inp.focus(); inp.select(); } else if (ro) { ro.focus(); ro.select(); } else okBtn?.focus(); }, 0);
  });
}
// Короткое объяснение «зачем это» во всплывающем окошке рядом с кнопкой
function whyPop(anchor, title, paras) {
  document.querySelector('.why-pop')?.remove();
  const m = el('div', { class: 'panel why-pop' }, el('b', {}, title), ...paras.map((t) => el('p', {}, t)));
  const close = () => { m.remove(); document.removeEventListener('pointerdown', out, true); window.removeEventListener('keydown', esc, true); };
  const out = (e) => { if (!m.contains(e.target) && !anchor.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.body.append(m);
  const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8))) + 'px';
  m.style.top = Math.round(r.bottom + 8 + h > innerHeight - 8 ? Math.max(8, r.top - h - 8) : r.bottom + 8) + 'px';
  setTimeout(() => { document.addEventListener('pointerdown', out, true); window.addEventListener('keydown', esc, true); }, 0);
}
const WHY_TPL = ['Зачем нужны шаблоны', [
  'Многие занятия повторяются с разными людьми. Готовить доску каждый раз заново долго, а открывать старую неудобно: на ней остались записи с прошлого занятия.',
  'Шаблон решает обе задачи. Вы один раз готовите урок, например теорию и задачи по квадратным уравнениям, и сохраняете его как шаблон. Перед следующим занятием нажимаете на шаблон и получаете новую чистую доску с этим уроком.']];
// В диалоге объяснение раскрывается прямо под ссылкой, чтобы не закрывать поле ввода
const whyInline = (label, [title, paras]) => {
  const txt = el('div', { class: 'why-inline', hidden: true }, ...paras.map((t) => el('p', {}, t)));
  const b = el('button', { class: 'why-link', type: 'button', onclick: () => { txt.hidden = !txt.hidden; } }, label);
  return el('div', { class: 'why-wrap' }, b, txt);
};
const whyBtn = (cls, label, w) => { const b = el('button', { class: cls, type: 'button' }, label); b.addEventListener('click', (e) => { e.stopPropagation(); whyPop(b, ...w); }); return b; };
// Всплывающие панели и меню всегда целиком на экране, даже если внутри что-то раскрылось или экран узкий
const ONSCREEN = '.pop, .bf-menu, .tpl-menu, .acc-menu, .mat-menu, .why-pop, .floating';
const keepRO = new ResizeObserver((ents) => { for (const e of ents) keepOnScreen(e.target); });
function keepOnScreen(n) {
  if (!n.isConnected) { keepRO.unobserve(n); return; }
  const cs = getComputedStyle(n); if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
  const r = n.getBoundingClientRect(); if (!r.width) return;
  const vw = innerWidth, vh = innerHeight;
  let dx = 0, dy = 0;
  if (r.right > vw - 8) dx = vw - 8 - r.right; if (r.left + dx < 8) dx = 8 - r.left;
  if (r.bottom > vh - 8) dy = vh - 8 - r.bottom; if (r.top + dy < 8) dy = 8 - r.top;
  if (dx) n.style.left = Math.round(n.offsetLeft + dx) + 'px';
  if (dy) n.style.top = Math.round(n.offsetTop + dy) + 'px';
}
new MutationObserver((recs) => {
  for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.matches?.(ONSCREEN)) { keepRO.observe(n); requestAnimationFrame(() => keepOnScreen(n)); }
}).observe(document.body, { childList: true, subtree: true });
window.addEventListener('resize', () => requestAnimationFrame(() => document.querySelectorAll(ONSCREEN).forEach(keepOnScreen)));
// Окно поверх окна: нижнее не реагирует на клавиши и нажатия, пока верхнее открыто
new MutationObserver(() => {
  const ms = [...document.querySelectorAll('body > .modal')];
  ms.forEach((m, i) => { m.inert = i < ms.length - 1; });
}).observe(document.body, { childList: true });
// Когда открывается окно поверх страницы, все выпадающие меню закрываются, чтобы не лежать поверх него
new MutationObserver((recs) => {
  for (const r of recs) for (const n of r.addedNodes) {
    if (n.nodeType === 1 && n.matches?.('.modal, .am-back, .hp')) {
      document.querySelectorAll('.tpl-menu, .bf-menu, .mat-menu, .acc-menu, .why-pop, .pop:not(.modal .pop)').forEach((x) => { if (!n.contains(x)) x.remove(); });
      return;
    }
  }
}).observe(document.body, { childList: true });
// Плашка внизу с таймером: действие выполнится через N секунд, пока можно «Отменить»
function undoBar(text, onCommit, onUndo, seconds = 6) {
  let box = document.querySelector('.undo-stack');
  if (!box) { box = el('div', { class: 'undo-stack' }); document.body.append(box); }
  let left = seconds, finished = false;
  const num = el('span', { class: 'undo-num' }, String(left));
  const ring = el('span', { class: 'undo-ring', style: `--t:${seconds}s` }, num);
  const finish = (undo) => {
    if (finished) return; finished = true; clearInterval(timer);
    bar.classList.add('out'); setTimeout(() => bar.remove(), 250);
    if (undo) onUndo?.(); else onCommit?.();
  };
  const bar = el('div', { class: 'undo-bar' }, ring, el('span', { class: 'undo-text' }, text),
    el('button', { class: 'undo-btn', onclick: () => finish(true) }, 'Отменить'));
  box.append(bar);
  const timer = setInterval(() => { left--; num.textContent = String(Math.max(0, left)); if (left <= 0) finish(false); }, 1000);
  window.addEventListener('pagehide', () => finish(false), { once: true });
  return { commitNow: () => finish(false) };
}

// ============ стартовый экран / комната ============
function roomFromHash() { const m = location.hash.match(/r=([a-z0-9-]+)/i); return m ? normalizeCode(m[1]) : null; }
// Предложения и сообщения о проблемах: своё окно вместо внешней формы. Письмо уходит на сервер Lodl и пересылается на почту.
const FB_KINDS = [['idea', 'Идея'], ['bug', 'Проблема'], ['wish', 'Пожелание']];
function feedbackDialog(kind = 'idea') {
  if (document.querySelector('.fb-dialog')) return;
  const close = () => { m.remove(); removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const PH = { idea: 'Например: хочу, чтобы можно было вставлять таблицы', bug: 'Что вы делали и что пошло не так. Например: нажала ластик, и доска перестала отвечать', wish: 'Любые мысли о Lodl' };
  const seg = el('div', { class: 'fb-seg' });
  const ta = el('textarea', { class: 'inp fb-ta', maxlength: 5000, rows: 6 });
  const mailIn = el('input', { class: 'inp', type: 'email', name: 'email', placeholder: 'Ваша почта, если хотите получить ответ', autocomplete: 'email' });
  // свои адреса — списком под полем: почта аккаунта и те, что уже оставляли раньше
  const known = [...new Set([account()?.email, ...(LS.get('fbMails', []) || [])].filter(Boolean))].slice(0, 4);
  const mailList = el('div', { class: 'fb-mails', hidden: true }, ...known.map((m) => el('button', { type: 'button', class: 'fb-mail', onpointerdown: (e) => { e.preventDefault(); mailIn.value = m; mailList.hidden = true; } }, m)));
  const showList = () => { const v = mailIn.value.trim().toLowerCase(); let any = false; for (const b of mailList.children) { const ok = !v || (b.textContent.startsWith(v) && b.textContent !== v); b.hidden = !ok; any ||= ok; } mailList.hidden = !known.length || !any; };
  mailIn.addEventListener('focus', showList); mailIn.addEventListener('input', showList); mailIn.addEventListener('blur', () => { mailList.hidden = true; });
  const mailBox = el('div', { class: 'fb-mailbox' }, mailIn, mailList);
  const err = el('div', { class: 'err' });
  const send = el('button', { class: 'btn primary fb-send' }, 'Отправить');
  const paintSeg = () => { seg.innerHTML = ''; for (const [k, t] of FB_KINDS) seg.append(el('button', { class: 'fb-seg-b' + (k === kind ? ' on' : ''), onclick: () => { kind = k; paintSeg(); ta.placeholder = PH[k]; ta.focus(); } }, t)); };
  paintSeg(); ta.placeholder = PH[kind];
  const body = el('div', { class: 'fb-body' },
    seg, ta, mailBox,
    err, el('div', { class: 'row end' }, el('button', { class: 'btn', onclick: close }, 'Отмена'), send));
  const panel = el('div', { class: 'panel dialog fb-dialog' },
    el('div', { class: 'dialog-h' }, el('b', {}, 'Сделаем Lodl лучше'), el('button', { class: 'ibtn fb-x', title: 'Закрыть', onclick: close }, '×')), body);
  const m = el('div', { class: 'modal', onpointerdown: (e) => { if (e.target === m) close(); } }, panel);
  send.addEventListener('click', async () => {
    const text = ta.value.trim();
    if (text.length < 3) { err.textContent = 'Напишите хотя бы пару слов'; ta.focus(); return; }
    send.disabled = true; err.textContent = '';
    const info = `${navigator.userAgent} · экран ${innerWidth}×${innerHeight} · ${roomFromHash() ? 'доска' : 'главная'}`;
    try { if (SERVER) await api('POST', '/feedback', { kind, text, contact: mailIn.value.trim(), info }); else await new Promise((r) => setTimeout(r, 400)); }
    catch (e) { send.disabled = false; err.textContent = e.message; return; }
    const cm = mailIn.value.trim().toLowerCase(); if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cm)) LS.set('fbMails', [cm, ...(LS.get('fbMails', []) || []).filter((x) => x !== cm)].slice(0, 3));
    body.innerHTML = '';
    body.append(el('div', { class: 'fb-done' }, el('div', { class: 'fb-done-ic', html: '<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-15"/></svg>' }),
      el('b', {}, 'Спасибо, сообщение отправлено'), el('p', {}, 'Мы прочитаем его в ближайшее время. Если вы оставили почту, ответим на неё.'),
      el('button', { class: 'btn primary', onclick: close }, 'Хорошо')));
  });
  ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send.click(); });
  ta.addEventListener('input', () => { err.textContent = ''; });
  mailIn.addEventListener('keydown', (e) => e.stopPropagation());
  addEventListener('keydown', onKey, true);
  document.body.append(m); setTimeout(() => ta.focus(), 30);
}
let room = roomFromHash();
// A second invite in this tab changes only the fragment. Reopen the document
// so the canvas, persistence and peer connections all use the new room.
window.addEventListener('hashchange', () => {
  const next = roomFromHash();
  if (next !== room && (next || ['#home','#boards',''].includes(location.hash))) location.reload();
});
if (SERVER) selectLibrary(LS,account()?.email);
enablePenScrolling();
const standaloneDemo = document.documentElement.hasAttribute('data-board-demo');
const fullHome = !standaloneDemo && (SERVER || document.documentElement.hasAttribute('data-lodl-home'));

// Переезд со старого адреса: старая страница передала доски и настройки этого браузера по одноразовой метке
async function importMoved(token) {
  const data = await fetch('/api/import/' + token).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!data) return;
  const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  for (const [k, v] of Object.entries(data.ls || {})) {
    if (!k.startsWith('doska:') || k === 'doska:moved' || k === 'doska:account' || typeof v !== 'string') continue;
    try {
      if (k === 'doska:recent') { // списки досок объединяем, ничего не теряя
        const mine = JSON.parse(localStorage.getItem(k) || '[]'), old = JSON.parse(v), seen = new Set(mine.map((r) => r.room));
        localStorage.setItem(k, JSON.stringify([...mine, ...old.filter((r) => r && r.room && !seen.has(r.room))].sort((a, b) => b.t - a.t)));
      } else if (localStorage.getItem(k) == null) localStorage.setItem(k, v);
    } catch {}
  }
  for (const [rm, ups] of Object.entries(data.rooms || {})) {
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(rm) || !Array.isArray(ups)) continue;
    try {
      const d = new Y.Doc(), p = new IndexeddbPersistence('doska-' + rm, d);
      await p.whenSynced;
      d.transact(() => { for (const u of ups) { try { Y.applyUpdate(d, dec(u)); } catch {} } });
      await new Promise((r) => setTimeout(r, 400)); await p.destroy(); d.destroy();
    } catch (e) { console.warn('import', rm, e); }
  }
}
const importTok = SERVER && new URLSearchParams(location.search).get('import');
if (importTok && /^[A-Za-z0-9_-]{20,40}$/.test(importTok)) {
  document.body.append(el('div', { class: 'boot-msg' }, 'Переносим ваши доски…'));
  importMoved(importTok).finally(() => location.replace(location.pathname + location.hash));
} else if (!room) showStart(); else startBoard(room);

function syncLibrary(render, status) {
  return librarySync(LS, {
    email: () => account()?.email,
    request: body => api('POST','/library/sync',body,{timeout:12000}),
    render, status
  });
}

function showStart() {
  const nameIn = el('input', { class: 'inp', placeholder: 'Ваше имя', value: prefs.name, maxlength: 30, autocomplete: 'off', spellcheck: 'false', title: 'Отображается у собеседника рядом с вашим курсором' });
  const titleIn = el('input', { class: 'inp', placeholder: 'Название новой доски', maxlength: 40, autocomplete: 'off' });
  const codeIn = el('input', { class: 'inp', placeholder: 'Код или ссылка на доску', autocomplete: 'off', spellcheck: 'false' });
  const err = el('div', { class: 'err' });
  const saveName = () => { prefs.name = nameIn.value.trim() || prefs.name; savePrefs(); };
  nameIn.addEventListener('change',saveName);
  const open = (code) => { saveName(); location.hash = 'r=' + code; };
  const create = (tpl = null, title = titleIn.value) => {
    const code = newRoomCode(); const t = (title.trim() || (tpl ? tpl.name : '')).slice(0, 40);
    if (t) LS.set('pendingTitle:' + code, t);
    if (tpl) LS.set('pendingTpl:' + code, tpl.id); // доска из шаблона: содержимое добавится при первом открытии
    LS.set('created:' + code, 1); // доску создали здесь — первый лист можно заводить сразу
    const recent = LS.get('recent', []); recent.unshift({ room: code, t: Date.now(), title: t }); LS.set('recent', recent);
    if (fullHome) {
      const folder = currentFolder();
      if (location.hash === '#boards' && folder) {
        LS.set('bfolderOf',{...folderOf(),[code]:folder.id});
        if (library) library.edit('move',code,{folder:folder.id});
      } else {
        LS.set('bfolderCur','');
      }
    }
    open(code);
  };
  const joinBoard = value => {
    const code = normalizeCode(value);
    if (!code) return value.trim() ? 'Неверный код. Формат: XXXX-XXXX-XXXX' : 'Вставьте код или ссылку на доску';
    open(code);
    return '';
  };
  const join = () => { err.textContent = joinBoard(codeIn.value); if (err.textContent) codeIn.focus(); };
  titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

  const listBox = el('div', { class: 'blist' });
  const hiddenRooms = new Set();
  const search = el('input', { class: 'inp', placeholder: 'Поиск по названию…' });
  // Папки для досок (Про): по темам и предметам
  let curFolder = LS.get('bfolderCur', '');
  const bfolders = () => LS.get('bfolders', []);
  const folderOf = () => LS.get('bfolderOf', {});
  const syncStatus = el('div', { class:'small muted', role:'status', hidden:true });
  const library = SERVER && syncLibrary(renderList, message => {
    syncStatus.textContent = message;
    syncStatus.hidden = !message;
  });
  const foldersRow = el('div', { class: 'bf-row' });
  // папок много — ряд листается колесом мыши, а по краям видно, что дальше есть ещё
  const rowEdges = () => { const r = foldersRow; r.classList.toggle('more-l', r.scrollLeft > 2); r.classList.toggle('more-r', r.scrollLeft + r.clientWidth < r.scrollWidth - 2); };
  foldersRow.addEventListener('wheel', (e) => { if (foldersRow.scrollWidth <= foldersRow.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; e.preventDefault(); foldersRow.scrollLeft += e.deltaY; }, { passive: false });
  foldersRow.addEventListener('scroll', rowEdges); new ResizeObserver(rowEdges).observe(foldersRow);
  // папки для досок входят в Про
  const foldersLocked = () => ACCOUNTS && !isPro();
  const currentFolder = () => !foldersLocked() && bfolders().find(f => f.id === curFolder);
  const normalizeFolder = s => s.trim().normalize().toLocaleLowerCase('ru');
  const validateFolder = id => name => {
    const key = normalizeFolder(name);
    return ['все','без папки'].includes(key) ||
      bfolders().some(f => f.id !== id && normalizeFolder(f.name) === key)
      ? 'Это название уже занято' : '';
  };
  async function newBoardFolder(moveRoom = '') {
    if (foldersLocked()) { openPro({ feature: 'folders' }); return; }
    const openedBy = account()?.email;
    const n = await uiDialog({ title: 'Новая папка', input: true, validate: validateFolder(), placeholder: 'Например: Петя, 9 класс', maxlength: 30, ok: 'Создать' });
    if (!n || foldersLocked() || account()?.email !== openedBy) return;
    const f = { id: uid(), name: n.slice(0, 30) };
    LS.set('bfolders', [...bfolders(), f]);
    curFolder = f.id; LS.set('bfolderCur', curFolder);
    if (moveRoom) LS.set('bfolderOf',{...folderOf(),[moveRoom]:f.id});
    search.value = '';
    renderList();
    if (library) library.edit('create',f.id,{name:f.name});
    if (library && moveRoom) library.edit('move',moveRoom,{folder:f.id});
  }
  function moveMenu(r, anchor) {
    document.querySelector('.bf-menu')?.remove();
    if (foldersLocked()) { openPro({ feature: 'folders' }); return; }
    const close = () => { m.remove(); document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!m.contains(e.target) && e.target !== anchor) close(); };
    const openedBy = account()?.email;
    const map = folderOf(); const curF = map[r.room] || '';
    const set = (id) => {
      if (openedBy !== account()?.email || foldersLocked() || (id && !bfolders().some(f => f.id === id))) return close();
      const mm = folderOf();
      if (id) mm[r.room] = id; else delete mm[r.room];
      LS.set('bfolderOf', mm); close(); renderList();
      if (library) library.edit('move',r.room,{folder:id});
    };
    const m = el('div', { class: 'pop panel bf-menu' }, el('div', { class: 'mh' }, 'Переложить в папку'),
      ...bfolders().map((f) => el('button', { class: 'mi' + (curF === f.id ? ' on' : ''), onclick: () => set(f.id) }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS.folder }), f.name))),
      curF ? el('button', { class: 'mi', onclick: () => set('') }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS.boards }), 'Без папки')) : null,
      el('button', { class: 'mi', onclick: () => { close(); newBoardFolder(r.room); } }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS.folderPlus }), 'Новая папка…')));
    document.body.append(m);
    const ar = anchor.getBoundingClientRect(), mr = m.getBoundingClientRect();
    m.style.left = Math.round(Math.min(ar.right - mr.width, innerWidth - mr.width - 8)) + 'px';
    m.style.top = Math.round(ar.bottom + mr.height + 8 > innerHeight ? ar.top - mr.height - 6 : ar.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', out, true), 0);
  }
  function folderMenu(f, anchor) {
    const openedBy = account()?.email;
    const unchanged = () => openedBy === account()?.email && bfolders().some(x => x.id === f.id && x.name === f.name);
    document.querySelector('.bf-menu')?.remove();
    const close = () => { m.remove(); document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!m.contains(e.target)) close(); };
    const m = el('div', { class: 'pop panel bf-menu' },
      el('button', { class: 'mi', onclick: async () => {
        close();
        const name = await uiDialog({ title:'Название папки', input:true, validate:validateFolder(f.id), value:f.name, maxlength:30, ok:'Сохранить' });
        if (!name || name === f.name || !unchanged()) return;
        LS.set('bfolders',bfolders().map(x => x.id === f.id ? {...x,name} : x));
        renderList();
        if (library) library.edit('rename',f.id,{name});
      } }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS.text }), 'Переименовать')),
      el('button', { class: 'mi danger', onclick: async () => {
        close();
        if (!await uiDialog({ title: `Удалить папку «${f.name}»?`, text: 'Доски не удалятся — они просто будут без папки.', ok: 'Удалить', danger: true, icon: 'trash' })) return;
        if (!unchanged()) return;
        const moved = Object.keys(folderOf()).filter((k) => folderOf()[k] === f.id);
        LS.set('bfolders', bfolders().filter((x) => x.id !== f.id)); const mm = folderOf(); for (const k of Object.keys(mm)) if (mm[k] === f.id) delete mm[k]; LS.set('bfolderOf', mm); renderList();
        if (library) library.edit('delete',f.id,{},moved);
      } }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS.trash }), 'Удалить папку')));
    document.body.append(m);
    const ar = anchor.getBoundingClientRect(); m.style.left = Math.round(Math.min(ar.left, innerWidth - m.offsetWidth - 8)) + 'px'; m.style.top = Math.round(ar.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', out, true), 0);
  }
  function renderFolders() {
    foldersRow.innerHTML = '';
    const fl = bfolders();
    if (curFolder && !fl.some((f) => f.id === curFolder)) {
      if (LS.get('bfolderCur','') === curFolder) LS.set('bfolderCur','');
      curFolder = '';
    }
    if (fl.length) foldersRow.append(el('button', { class: 'bf-chip' + (curFolder ? '' : ' on'), onclick: () => { curFolder = ''; LS.set('bfolderCur', ''); renderList(); } }, 'Все'));
    for (const f of fl) {
      const c = el('button', { class: 'bf-chip' + (curFolder === f.id ? ' on' : ''), title: f.name.length > 18 ? f.name : null, onclick: () => { curFolder = f.id; LS.set('bfolderCur', f.id); renderList(); } }, f.name);
      c.addEventListener('contextmenu', (e) => { e.preventDefault(); folderMenu(f, c); });
      foldersRow.append(c);
    }
    foldersRow.hidden = !fl.length;
    requestAnimationFrame(() => {
      const on = foldersRow.querySelector('.bf-chip.on');
      if (on) { const rr = foldersRow.getBoundingClientRect(), cr = on.getBoundingClientRect(); if (cr.left < rr.left) foldersRow.scrollLeft -= rr.left - cr.left + 8; else if (cr.right > rr.right) foldersRow.scrollLeft += cr.right - rr.right + 8; }
      rowEdges();
    });
  }
  const newFolderBtn = el('button', { class: 'bf-add', title: 'Папка для досок', onclick: () => newBoardFolder() }, el('span', { class: 'ic', html: ICONS.folderPlus }));
  function renderList() {
    const all = LS.get('recent', []);
    const q = search.value.trim().toLowerCase();
    const compact = q.replace(/[\s-]/g,'');
    renderFolders();
    newFolderBtn.hidden = !fullHome && !all.length; newFolderBtn.classList.toggle('pro-locked', foldersLocked());
    const fmap = folderOf();
    const rows = all.filter((r) => !hiddenRooms.has(r.room) && (!q || (r.title || '').toLowerCase().includes(q) || r.room.includes(q) || (compact && r.room.replaceAll('-','').includes(compact))) && (!curFolder || fmap[r.room] === curFolder));
    listBox.innerHTML = '';
    if (!all.length) { listBox.append(el('div', { class: 'small muted empty-list' }, 'Досок пока нет')); return; }
    for (const r of rows) {
      const cl = inCloud(r.room);
      const cloud = cl ? el('span', { class: 'bcloud ok', title: 'Доска сохранена в аккаунте и открывается на любом устройстве', html: ICONS.cloudOk }) : null;
      const fname = !curFolder && fmap[r.room] ? bfolders().find((f) => f.id === fmap[r.room])?.name : null;
      const mv = el('button', { class: 'bmove', title: 'Переложить в папку', onclick: (e) => { e.stopPropagation(); moveMenu(r, mv); } }, el('span', { class: 'ic', html: ICONS.folder }));
      listBox.append(el('div', { class: 'brow' },
        el('button', { class: 'bopen', title: r.title || r.room, onclick: () => open(r.room) },
          el('span', { class: 'bname' + (r.title ? '' : ' empty') }, r.title || 'Без названия'),
          el('span', { class: 'bmeta' }, cloud, r.room.toUpperCase() + ' · ' + new Date(r.t).toLocaleDateString('ru-RU'), fname ? el('span', { class: 'bfold' }, fname) : null)),
        mv,
        el('button', { class: 'bdel', title: account() ? 'Удалить с устройства и из списка моих досок в аккаунте' : 'Удалить с этого устройства', onclick: () => {
          const deletedBy = account()?.email;
          hiddenRooms.add(r.room); renderList();
          undoBar(`Доска «${r.title || 'Без названия'}» удалена`, () => {
            if (deletedBy !== account()?.email) { hiddenRooms.delete(r.room); renderList(); return; }
            try { indexedDB.deleteDatabase('doska-' + r.room); } catch {}
            forgetHistory(r.room);
            for (const k of ['views:', 'lastPage:', 'unsaved:', 'hwDone:']) localStorage.removeItem('doska:' + k + r.room);
            const mm = folderOf(); delete mm[r.room]; LS.set('bfolderOf',mm);
            LS.set('recent', LS.get('recent', []).filter((x) => x.room !== r.room)); hiddenRooms.delete(r.room); renderList();
            if (library) library.edit('forget',r.room);
          }, () => { hiddenRooms.delete(r.room); renderList(); });
        } }, '×')));
    }
    if (!rows.length) listBox.append(el('div', { class: 'small muted' }, curFolder && !q ? 'В этой папке пока нет досок' : 'Ничего не нашлось'));
  }
  search.addEventListener('input', renderList);
  codeIn.addEventListener('input', () => { err.textContent = ''; });
  // Шаблоны уроков: кнопка рядом с «Создать», видна, когда шаблоны есть
  const tplBtn = el('button', { class: 'btn tpl-btn', hidden: true, title: 'Создать доску из шаблона', html: ICONS.copy });
  const paintTpl = async () => { tplBtn.hidden = !ACCOUNTS || !(await listTemplates()).length; }; // на сайте без оплаты Про скрыт
  tplBtn.addEventListener('click', async () => {
    document.querySelector('.tpl-menu')?.remove();
    const list = await listTemplates(); if (!list.length) return;
    const close = () => { m.remove(); document.removeEventListener('pointerdown', out, true); };
    const out = (e) => { if (!m.contains(e.target) && !e.target.closest?.('.why-pop') && e.target !== tplBtn && !tplBtn.contains(e.target)) close(); };
    const rows = list.map((t) => el('div', { class: 'tpl-row' },
      el('button', { class: 'tpl-open', onclick: () => { close(); if (!isPro()) { openPro({ feature: 'templates' }); return; } create(t); } },
        el('img', { class: 'tpl-th', src: t.thumb || '', alt: '' }),
        el('span', { class: 'tpl-txt' }, el('b', {}, t.name), el('span', {}, new Date(t.t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })))),
      el('button', { class: 'tpl-del', title: 'Удалить шаблон', onclick: async () => {
        close();
        if (!await uiDialog({ title: `Удалить шаблон «${t.name}»?`, text: 'Доски, созданные из него, останутся.', ok: 'Удалить', danger: true, icon: 'trash' })) { tplBtn.click(); return; }
        await deleteTemplate(t.id); await paintTpl(); if (!tplBtn.hidden) tplBtn.click();
      } }, '×')));
    const scroll = el('div', { class: 'tpl-list' }, ...rows);
    const m = el('div', { class: 'pop panel tpl-menu' },
      el('div', { class: 'tpl-head' }, el('span', { class: 'mh' }, 'Новая доска из шаблона'), whyBtn('why-q', '?', WHY_TPL)), scroll);
    document.body.append(m);
    const r = tplBtn.getBoundingClientRect();
    scroll.style.maxHeight = Math.max(160, Math.min(420, innerHeight - r.bottom - 70)) + 'px';
    m.style.left = Math.round(Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))) + 'px'; m.style.top = Math.round(r.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', out, true), 0);
  });
  paintTpl();
  // Без входа доски живут только в этом браузере. Говорим об этом один раз, пока строку не закроют.
  const hint = el('div', { class: 'login-hint', hidden: true },
    el('span', { class: 'ic', html: ICONS.cloud }),
    el('span', { class: 'lh-t' }, 'Сейчас доски хранятся только в этом браузере. Войдите по почте, и они будут открываться на любом устройстве.'),
    el('button', { class: 'lh-go', onclick: () => openLogin() }, 'Войти'),
    el('button', { class: 'lh-x', title: 'Скрыть', onclick: () => { LS.set('loginHintOff', 1); paintHint(); } }, '×'));
  const paintHint = () => { hint.hidden = !ACCOUNTS || !!account() || LS.get('loginHintOff', 0) || !LS.get('recent', []).length; };
  const card = fullHome
    ? el('div', {class:'start-card'},syncStatus,foldersRow,listBox)
    : el('div', { class: 'start-card' },
    // на сайте без верхней панели название Lodl стоит в заголовке карточки
    el('div', { class: 'start-head' }, el('h1', {}, 'Доска для занятий')),
    nameIn,
    el('div', { class: 'srow' }, titleIn, el('button', { class: 'btn primary', onclick: () => create() }, 'Создать'), tplBtn),
    el('div', { class: 'srow' }, codeIn, el('button', { class: 'btn', onclick: join }, 'Подключиться')),
    err,
    el('div', { class: 'mh2 bl-head' }, el('span', {}, 'Мои доски'), newFolderBtn),
    syncStatus,
    foldersRow,
    LS.get('recent', []).length > 6 ? search : null,
    listBox,
  );
  renderList(); paintHint();
  // после входа список досок объединяется со списком в аккаунте
  let owner = account()?.email;
  if (library) {
    const refresh = () => { if (!document.hidden && card.isConnected) library.sync(); };
    library.sync();
    window.addEventListener('online',refresh);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('storage',e => {
      if (['doska:bfolders','doska:bfolderOf','doska:recent'].includes(e.key)) renderList();
    });
    setInterval(refresh,30000);
  }
  const off = onAccount(() => {
    if (!card.isConnected) { off(); return; }
    if (account()?.email !== owner) {
      owner = account()?.email;
      if (library) selectLibrary(LS,owner);
      curFolder = LS.get('bfolderCur','');
      search.value = '';
      hiddenRooms.clear();
      syncStatus.hidden = true;
      if (library) library.sync();
      paintTpl();
    }
    renderList(); paintHint();
  });
  const top = el('header', { class: 'home-top' },
    el('div', { class: 'home-brand' }, el('span', { class: 'am-mark sm', html: '<svg viewBox="0 0 64 64"><path d="M14 16h36a5 5 0 0 1 5 5v19a5 5 0 0 1-5 5H28l-9 8v-8h-5a5 5 0 0 1-5-5V21a5 5 0 0 1 5-5z" fill="#fff"/><path d="M18 35c4-9 8-9 11-2s7 6 11-4" fill="none" stroke="#4263eb" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="45.5" cy="25" r="3.2" fill="#ff922b"/></svg>' }), 'Lodl'),
    accountControls());
  // условия, реквизиты и политика: их проверяет платёжный сервис, и они нужны покупателям
  const legal = el('div', { class: 'legal' }, el('a', { href: 'terms.html#prices', target: '_blank', rel: 'noopener' }, 'Lodl Про: 199 ₽ в месяц или 1 990 ₽ в год'), el('span', {}, '·'), el('a', { href: 'terms.html', target: '_blank', rel: 'noopener' }, 'Условия и реквизиты'), el('span', {}, '·'), el('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, 'Политика конфиденциальности'));
  if (fullHome) {
    const home = el('div', {id:'start',class:'with-top'},top);
    document.body.append(home);
    mountHome({
      home, card, hint, legal, nameIn, tplBtn, search, folderButton:newFolderBtn, currentFolder,
      showFolderMenu: anchor => {
        const f = bfolders().find(f => f.id === curFolder);
        if (f) folderMenu(f,anchor);
      },
      createBoard: title => create(null,title), joinBoard,
      feedback: () => feedbackDialog(),
    });
    return;
  }
  const fbk = feedbackCard();
  document.body.append(el('div', { id: 'start', class: 'with-top' }, top, el('div', { class: 'home-row' }, el('div', { class: 'start-col' }, hint, card, legal), fbk)));
  floatFeedback(fbk, card.parentElement);
}
// Карточку предложений можно перетащить куда угодно, кроме главного окна и верхней панели.
// Пока её несут, она наклоняется по ходу движения, а отпущенная мягко встаёт на место.
// Её можно свернуть в круглую лампочку. Место и свёрнутость запоминаются.
function floatFeedback(fbk, col) {
  const wide = () => innerWidth > 780;
  const st = LS.get('fbk', {}) || {};
  let x = 0, y = 0, placed = false;
  const box = () => fbk.getBoundingClientRect();
  const keepOut = () => { const r = col.getBoundingClientRect(); return { l: r.left - 18, t: r.top - 18, r: r.right + 18, b: r.bottom + 18 }; };
  // не за краем экрана, не на верхней панели и не поверх главного окна: если задели окно — отодвигаем в ближнюю сторону
  const fit = (nx, ny) => {
    const w = fbk.offsetWidth, h = fbk.offsetHeight, W0 = innerWidth, H0 = innerHeight, top0 = 72;
    nx = clamp(nx, 10, Math.max(10, W0 - w - 10)); ny = clamp(ny, top0, Math.max(top0, H0 - h - 10));
    const k = keepOut();
    if (nx < k.r && nx + w > k.l && ny < k.b && ny + h > k.t) {
      const opts = [[k.l - w - nx, 0], [k.r - nx, 0], [0, k.t - h - ny], [0, k.b - ny]]
        .map(([dx, dy]) => [nx + dx, ny + dy, Math.abs(dx) + Math.abs(dy)])
        .filter(([ax, ay]) => ax >= 10 && ax + w <= W0 - 10 && ay >= top0 && ay + h <= H0 - 10);
      if (opts.length) { opts.sort((a, b) => a[2] - b[2]); nx = opts[0][0]; ny = opts[0][1]; }
      else return null; // рядом места нет
    }
    return [nx, ny];
  };
  const apply = (anim) => { fbk.classList.toggle('settle', !!anim); fbk.style.left = x + 'px'; fbk.style.top = y + 'px'; };
  const home = () => { // по умолчанию — посередине свободного места слева, на уровне главного окна
    const k = col.getBoundingClientRect(), w = fbk.offsetWidth;
    return [Math.max(10, (k.left - w) / 2), k.top + 6];
  };
  const place = (anim = false) => {
    if (!wide()) { fbk.classList.remove('floating-fbk', 'mini'); fbk.style.left = fbk.style.top = ''; placed = false; return; }
    fbk.classList.add('floating-fbk');
    fbk.classList.toggle('mini', !!st.mini);
    const want = st.fx != null ? [st.fx * innerWidth, st.fy * innerHeight] : home();
    let p = fit(want[0], want[1]);
    if (!p && !st.mini) { fbk.classList.add('mini'); p = fit(want[0], want[1]) || [10, 80]; } // большой карточке места нет — показываем лампочку
    [x, y] = p || [10, 80]; apply(anim && placed); placed = true;
  };
  // перетаскивание
  let drag = null;
  fbk.addEventListener('pointerdown', (e) => {
    if (!wide() || e.button !== 0 || e.target.closest('.fbk-opt, .fbk-min')) return;
    e.preventDefault(); fbk.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, dx: e.clientX - x, dy: e.clientY - y, sx: e.clientX, sy: e.clientY, vx: 0, lt: e.timeStamp, lx: e.clientX, moved: false };
    fbk.classList.add('drag'); fbk.classList.remove('settle');
  });
  fbk.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
    const dt = Math.max(1, e.timeStamp - drag.lt); drag.vx = drag.vx * 0.7 + ((e.clientX - drag.lx) / dt) * 0.3; drag.lt = e.timeStamp; drag.lx = e.clientX;
    x = clamp(e.clientX - drag.dx, 4, innerWidth - fbk.offsetWidth - 4); y = clamp(e.clientY - drag.dy, 66, innerHeight - fbk.offsetHeight - 4);
    fbk.style.setProperty('--tilt', clamp(drag.vx * 9, -10, 10).toFixed(2) + 'deg');
    apply(false);
  });
  const drop = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved; drag = null;
    fbk.classList.remove('drag'); fbk.style.setProperty('--tilt', '0deg');
    if (!moved) { if (fbk.classList.contains('mini')) { st.mini = false; LS.set('fbk', st); place(true); } return; } // щелчок по лампочке — развернуть
    const p = fit(x, y) || home(); [x, y] = p; apply(true);
    st.fx = x / innerWidth; st.fy = y / innerHeight; LS.set('fbk', st);
  };
  fbk.addEventListener('pointerup', drop); fbk.addEventListener('pointercancel', drop);
  // свернуть в лампочку
  const min = el('button', { class: 'fbk-min', title: 'Свернуть', 'aria-label': 'Свернуть', onclick: (e) => { e.stopPropagation(); st.mini = true; LS.set('fbk', st); place(true); } }, el('span', {}));
  fbk.append(min, el('div', { class: 'fbk-grip', 'aria-hidden': 'true' }));
  fbk.title = '';
  requestAnimationFrame(() => { place(false); fbk.classList.add('ready'); });
  addEventListener('resize', () => place(false));
  new ResizeObserver(() => { if (!drag) place(false); }).observe(col);
}
// Карточка «Предложения и проблемы» слева от главной: лампочка рисуется сама, как ручкой на доске
function feedbackCard() {
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const IC = {
    idea: svg('<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>'),
    bug: svg('<path d="M12 8v5M12 16.5v.01"/><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/>'),
    wish: svg('<path d="M12 3.5l2.4 5 5.4.6-4 3.7 1.1 5.3L12 15.4 7.1 18.1l1.1-5.3-4-3.7 5.4-.6z"/>'),
    go: svg('<path d="M9 6l6 6-6 6"/>'),
  };
  const art = '<svg class="fbk-doodle" viewBox="0 0 120 120" aria-hidden="true">'
    + '<path class="d1" d="M60 22c-18 0-30 13-30 29 0 11 6 18 12 24 4 4 5 8 5 12h26c0-4 1-8 5-12 6-6 12-13 12-24 0-16-12-29-30-29z"/>'
    + '<path class="d2" d="M49 96h22M52 105h16"/>'
    + '<path class="d3" d="M60 6v7M27 19l5 5M93 19l-5 5M14 51h8M98 51h8"/>'
    + '<path class="d4" d="M52 70l4-7 4 7 4-7 4 7"/></svg>';
  const opt = (ic, t, d) => el('button', { class: 'fbk-opt', onclick: () => feedbackDialog(ic === 'idea' ? 'idea' : ic === 'bug' ? 'bug' : 'wish') },
    el('span', { class: 'fbk-ic', html: IC[ic] }), el('span', { class: 'fbk-t' }, el('b', {}, t), el('span', {}, d)), el('span', { class: 'fbk-go', html: IC.go }));
  return el('aside', { class: 'fbk' },
    el('div', { class: 'fbk-art', html: art, title: 'Предложения и проблемы' }),
    el('h2', {}, 'Сделаем Lodl лучше вместе'),
    el('p', {}, 'Расскажите, что мешает на уроке и чего не хватает. Мы читаем каждое сообщение и исправляем найденное.'),
    opt('idea', 'Предложить идею', 'Что добавить в доску'),
    opt('bug', 'Сообщить о проблеме', 'Ошибка или неудобство'),
    opt('wish', 'Написать пожелание', 'Любые мысли о Lodl'));
}

// ============ доска ============
function startBoard(room) {
  const prev = LS.get('recent', []);
  const old = prev.find((r) => r.room === room);
  const recent = prev.filter((r) => r.room !== room);
  recent.unshift({ room, t: Date.now(), title: old?.title || LS.get('pendingTitle:' + room, '') || '' });
  LS.set('recent', recent.slice(0, SERVER ? 200 : 20));
  if (SERVER && account()) {
    pushBoard(recent[0], true).catch(() => {});
    // A navigation can cancel the request that placed a new lesson in its folder.
    if (!standaloneDemo && LS.get('library:'+account().email,null)?.edits?.length) {
      const pending = syncLibrary(() => {}, () => {});
      pending.sync();
      window.addEventListener('online',pending.sync);
    }
  }
  navigator.storage?.persist?.();

  const doc = new Y.Doc();
  const yItems = doc.getMap('items');
  const yPages = doc.getMap('pages');
  const yMeta = doc.getMap('meta');
  const LOCAL = 'local';
  const NOUNDO = 'noundo';
  const undo = new Y.UndoManager([yItems], { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 });

  const hub = new Hub(doc, me);
  let receivedInk, connectionDetails;
  document.addEventListener('visibilitychange',()=>hub.record(document.hidden?'hidden':'visible'));
  const idb = new IndexeddbPersistence('doska-' + room, doc);
  // Страховка от потери последних штрихов: если вкладку закрыли или обновили сразу после письма,
  // запись в IndexedDB может не успеть. Тогда изменения последних секунд сохраняются в localStorage и возвращаются при открытии.
  const UNSAVED = 'doska:unsaved:' + room;
  let recentUpd = [];
  doc.on('update', (u, origin) => { if (origin === idb || origin === 'unsaved') return; const now = Date.now(); recentUpd.push({ t: now, u }); while (recentUpd.length && now - recentUpd[0].t > 8000) recentUpd.shift(); });
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const saveUnsaved = () => {
    const now = Date.now(); recentUpd = recentUpd.filter((x) => now - x.t <= 8000); if (!recentUpd.length) return;
    try {
      const data = b64(recentUpd.length === 1 ? recentUpd[0].u : Y.mergeUpdates(recentUpd.map((x) => x.u)));
      // большие вставки (картинки) не кладём, чтобы не занять всё место, нужное для настроек
      if (data.length < 1500000) localStorage.setItem(UNSAVED, data); else localStorage.removeItem(UNSAVED);
    } catch {}
  };
  window.addEventListener('pagehide', saveUnsaved);
  window.addEventListener('beforeunload', saveUnsaved);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveUnsaved(); });
  idb.whenSynced.then(() => {
    let raw = null; try { raw = localStorage.getItem(UNSAVED); } catch {} if (!raw) return;
    try { Y.applyUpdate(doc, Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)), 'unsaved'); } catch (e) { console.warn('unsaved', e); }
    // убираем, когда IndexedDB точно записала возвращённое
    setTimeout(() => { try { localStorage.removeItem(UNSAVED); } catch {} }, 3000);
  });

  // ---------- кэш модели ----------
  const items = new Map();
  const remoteLive = new Map();
  const liveEnded = new Set();
  const waitingForInk = new Set();
  function finishRemoteInk(id) {
    remoteLive.delete(id);
    waitingForInk.delete(id);
    liveEnded.add(id);
    if (liveEnded.size > 500) liveEnded.delete(liveEnded.values().next().value);
  }
  let pageListCache = null, pageItemsCache = new Map();
  const shadeIds = new Set();
  function refreshItem(id) {
    const m = yItems.get(id);
    if (!m) {
      // An undo can beat both the first live packet and pen-up on another path.
      if (items.get(id)?.type === 'stroke' || remoteLive.has(id) || waitingForInk.has(id)) finishRemoteInk(id);
      items.delete(id); shadeIds.delete(id);
      return;
    }
    const it = Object.assign(m.toJSON(), { id }); items.set(id, it);
    if (it.type === 'stroke' && (remoteLive.has(id) || waitingForInk.has(id))) finishRemoteInk(id);
    if (it.type === 'shade' && Array.isArray(it.cover)) shadeIds.add(id); else shadeIds.delete(id);
  }
  // шторка всегда лежит поверх того, что закрывает
  function refitShades() { for (const id of shadeIds) { const sh = items.get(id); if (sh) items.set(id, fitShade(sh, (i) => items.get(i))); } }
  const undoPages = new Set();
  yItems.observeDeep((events, txn) => {
    const changed = new Set();
    for (const ev of events) {
      if (ev.target === yItems) for (const k of ev.changes.keys.keys()) changed.add(k);
      else { const id = ev.target.get('id'); if (id) changed.add(id); }
    }
    const hadBefore = new Set([...changed].filter((id) => items.has(id)));
    for (const id of changed) {
      const before = items.get(id);
      refreshItem(id);
      if (txn.origin === undo) { const it = items.get(id) || before; if (it) undoPages.add(it.page); }
    }
    const single = changed.size === 1 && !hadBefore.size && !shadeIds.size
      ? items.get(changed.values().next().value) : null;
    const stroke = single?.type === 'stroke' ? single : null;
    if (stroke) {
      // While both pens are moving we often get the same z from two writers.
      // Keep exactly the same order as a fresh load, without sorting the board.
      const cached = pageItemsCache.get(stroke.page);
      if (cached) {
        const next = cached.slice();
        let i = next.length;
        while (i && itemOrder(next[i - 1], stroke) > 0) i--;
        next.splice(i, 0, stroke);
        pageItemsCache.set(stroke.page, next);
      }
    } else {
      refitShades();
      pageItemsCache.clear();
    }
    // собеседник закончил действие и сохранил его — его промежуточный вид больше не нужен (иначе на миг двоится)
    let pvDrop = false;
    const preview = remotePv?.get(txn.origin?.remote?.id);
    if (preview && (preview.tmp || preview.ov || preview.hid.size || preview.er)) {
      preview.tmp = null; preview.ov = null; preview.hid.clear(); preview.er = null; pvDrop = true;
    }
    for (const id of [...S.sel]) if (!items.has(id)) S.sel.delete(id);
    if (S.editingId && !items.has(S.editingId)) closeEditors(false);
    // Только что добавленные объекты поверх всего — дорисовываем их, не перерисовывая весь лист.
    // Это главное, что держит 60 кадров/с на заполненной доске при быстром письме.
    const added = [...changed].filter((id) => !hadBefore.has(id) && items.has(id));
    // «Глаз»: собеседник добавил картинку, текст, формулу, фигуру — показываем это по центру
    if (S.follow && txn.origin && txn.origin.remote && txn.origin.remote.id === S.follow) {
      const its = added.map((id) => items.get(id)).filter((it) => it.page === S.page && it.type !== 'stroke');
      if (its.length) {
        let b = null; for (const it of its) { const w = worldBox(it); b = b ? [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])] : w; }
        const big = its.some((it) => it.type === 'image');
        queueMicrotask(() => followCenter((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, big ? b : null));
      }
    }
    const onPage = added.filter((id) => items.get(id).page === S.page);
    const simple = !dirtyMain && !pvDrop && added.length === changed.size && !S.ov && !S.hidden.size && !S.cutPv &&
      (!onPage.length || (stroke && ![...remotePv.values()].some(changesCanvas) ? canAppendStroke(stroke) :
        pageItems().slice(-onPage.length).every(it => changed.has(it.id))));
    if (simple) {
      if (onPage.length === 1) pendingAppend.push(onPage[0]);
      else if (onPage.length) for (const it of pageItems().slice(-onPage.length)) pendingAppend.push(it.id);
      invalidate(false);
    }
    else invalidate();
  });
  yPages.observeDeep(() => {
    pageListCache = null; renderPages();
    if (S.page && !pages().some((p) => p.id === S.page) && pages()[0]) setPage(pages()[0].id);
    else if (S.page && !S.pageShown && pages().some((p) => p.id === S.page)) setPage(S.page, true); // дождались листов собеседника
  });
  yMeta.observe(() => invalidate());

  function pages() {
    if (!pageListCache) {
      pageListCache = [...yPages.entries()].filter(([, m]) => !m.get('deletedAt')).map(([id, m]) => ({ id, name: m.get('name'), order: m.get('order') }))
        .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
    }
    return pageListCache;
  }
  function itemOrder(p, q) { return p.z - q.z || (p.id < q.id ? -1 : p.id === q.id ? 0 : 1); }
  function canAppendStroke(stroke) {
    const list = pageItems();
    if (list.at(-1) === stroke) return true;
    const [x0,y0,x1,y1] = worldBox(stroke), pad = 2 / S.view.z;
    for (let i = list.length - 1; i >= 0; i--) {
      const above = list[i];
      if (above === stroke) return true;
      if (above.type !== 'stroke' || above.rot || stroke.rot) return false;
      const [a,b,c,d] = worldBox(above);
      if (x1 + pad >= a && x0 - pad <= c && y1 + pad >= b && y0 - pad <= d) return false;
    }
    return false;
  }
  function pageItems(page = S.page) {
    let a = pageItemsCache.get(page);
    if (!a) {
      a = [];
      for (const it of items.values()) if (it.page === page) a.push(it);
      a.sort(itemOrder);
      pageItemsCache.set(page, a);
    }
    return a;
  }
  const zTop = (page) => { const a = pageItems(page); return a.length ? a[a.length - 1].z + 1 : 1; };
  function addItem(data) {
    const m = new Y.Map();
    for (const [k, v] of Object.entries(data)) if (v !== undefined && !k.startsWith('_')) m.set(k, v);
    yItems.set(data.id, m);
  }
  function setFields(id, fields) { const m = yItems.get(id); if (m) for (const [k, v] of Object.entries(fields)) m.set(k, v); }
  const act = (f) => doc.transact(f, LOCAL);
  // копии объектов с новыми номерами; шторка в копии закрывает копии своих объектов
  function cloneItems(list, patch = () => ({})) {
    const map = new Map(list.map((it) => [it.id, uid()]));
    for (const it of list) {
      const c = Object.fromEntries(Object.entries(it).filter(([k]) => k[0] !== '_'));
      c.id = map.get(it.id); Object.assign(c, patch(it));
      if (Array.isArray(c.cover)) c.cover = c.cover.map((i) => map.get(i)).filter(Boolean);
      addItem(c);
    }
    return [...map.values()];
  }

  // ---------- состояние ----------
  const S = {
    tool: 'pen', page: null, view: { x: 0, y: 0, z: 1 }, sel: new Set(), editingId: null,
    ov: null, hidden: new Set(), pieces: null, space: false, follow: null,
  };
  const viewByPage = LS.get('views:' + room, {});

  // ---------- DOM ----------
  const app = el('div', { id: 'app' });
  const cvMain = el('canvas', { id: 'cv-main' });
  const cvOver = el('canvas', { id: 'cv-over' });
  const ctx = cvMain.getContext('2d', { alpha: false });
  // Both layers are presented together after frameBody commits the stroke.
  const octx = cvOver.getContext('2d');
  const topLeft = el('div', { class: 'bar tl' });
  const toolbar = el('div', { class: 'bar toolbar' });
  const topRight = el('div', { class: 'bar tr' });
  const selBar = el('div', { class: 'bar selbar', hidden: true });
  const toasts = el('div', { class: 'toasts' });
  const layer = el('div', { class: 'layer' }); // редакторы текста и т.п.
  app.append(cvMain, cvOver, layer, topLeft, toolbar, topRight, selBar, toasts);

  // ---------- ползунок справа: листать длинный урок, не крутя колесо ----------
  // Показывает, где экран внутри всего, что написано на листе. Тянешь — доска едет; щелчок по дорожке — на экран вверх или вниз.
  // Только там, где есть мышь: на телефоне и планшете лист и так листают пальцем.
  const vbar = el('div', { class: 'vscroll', hidden: true }, el('div', { class: 'vthumb' }));
  const vthumb = vbar.firstChild;
  app.append(vbar);
  const FINE = matchMedia('(any-pointer: fine)');
  let sbArr = null, sbB = null, sbDrag = null;
  function contentY() {
    const a = pageItems();
    if (a !== sbArr) { sbArr = a; sbB = null; for (const it of a) { const w = worldBox(it); sbB = sbB ? [Math.min(sbB[0], w[1]), Math.max(sbB[1], w[3])] : [w[1], w[3]]; } }
    return sbB;
  }
  function vRange() { // мир по вертикали: что видно [v0, v1] и докуда можно листать [t0, t1]
    const z = S.view.z, v0 = -S.view.y / z, v1 = (H - S.view.y) / z, c = contentY();
    if (!c) return null;
    // ниже последней записи оставляем полэкрана: там пишут дальше
    return { v0, v1, t0: Math.min(v0, c[0] - 40 / z), t1: Math.max(v1, c[1] + (v1 - v0) * 0.5) };
  }
  function vGeom(r, L) { const span = r.t1 - r.t0, vis = r.v1 - r.v0; const th = Math.min(L, Math.max(36, (L * vis) / span)); return { span, vis, th, k: span - vis > 1e-9 ? (L - th) / (span - vis) : 0 }; }
  function placeVbar() {
    const r = sbDrag ? { ...sbDrag.r, v0: -S.view.y / S.view.z, v1: (H - S.view.y) / S.view.z } : vRange();
    if (!FINE.matches || !r) { vbar.hidden = true; return; }
    // не залезаем под верхние кнопки, под масштаб внизу и под панель инструментов, если она справа
    let zb; try { zb = zoomBar.getBoundingClientRect(); } catch { return; } // панель масштаба создаётся позже, при самой первой отрисовке её ещё нет
    const tr = topRight.getBoundingClientRect(), tb = toolbar.getBoundingClientRect();
    const right = toolbar.classList.contains('vert') && tb.left > W / 2 ? W - tb.left + 6 : 8; // чуть отступаем от края экрана
    const top = Math.max(60, tr.bottom + 8), bottom = Math.max(70, zb.height ? H - zb.top + 8 : 70);
    vbar.style.right = right + 'px'; vbar.style.top = top + 'px'; vbar.style.bottom = bottom + 'px';
    vbar.hidden = false;
    const L = Math.max(40, H - top - bottom), g = vGeom(r, L);
    vthumb.style.height = g.th + 'px';
    vthumb.style.transform = `translateY(${clamp((r.v0 - r.t0) * g.k, 0, L - g.th)}px)`;
    vbar.classList.toggle('full', g.k === 0);
  }
  vthumb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const r = vRange(); if (!r) return;
    sbDrag = { r, y0: e.clientY, vy: S.view.y }; vbar.classList.add('drag');
    try { vthumb.setPointerCapture(e.pointerId); } catch {}
  });
  vthumb.addEventListener('pointermove', (e) => {
    if (!sbDrag) return;
    const r = sbDrag.r, g = vGeom(r, vbar.clientHeight); if (!g.k) return;
    // сдвиг ползунка в пикселях → сдвиг листа в мире; дальше краёв листа не уезжаем
    const z = S.view.z, v0 = -sbDrag.vy / z, nv0 = clamp(v0 + (e.clientY - sbDrag.y0) / g.k, r.t0, r.t1 - g.vis);
    S.view.y = -nv0 * z; viewChanged();
  });
  const endV = () => { if (!sbDrag) return; sbDrag = null; vbar.classList.remove('drag'); invalidate(false); };
  vthumb.addEventListener('pointerup', endV); vthumb.addEventListener('pointercancel', endV); vthumb.addEventListener('lostpointercapture', endV);
  vbar.addEventListener('pointerdown', (e) => { // щелчок по дорожке: на экран выше или ниже
    if (e.target !== vbar || e.button !== 0) return; e.preventDefault();
    const tb = vthumb.getBoundingClientRect();
    S.view.y += (e.clientY < tb.top ? 1 : -1) * H * 0.85; viewChanged();
  });
  vbar.addEventListener('wheel', (e) => { e.preventDefault(); S.view.y -= e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; viewChanged(); }, { passive: false });
  FINE.addEventListener?.('change', () => invalidate(false));
  const unpinSelBar = () => { selBar._pin = null; };
  cvOver.addEventListener('pointerdown', unpinSelBar, true); addEventListener('keydown', unpinSelBar, true);
  document.body.append(app);
  let W = 0, H = 0, DPR = 1;
  function resize() {
    DPR = window.devicePixelRatio || 1; W = window.innerWidth; H = window.innerHeight;
    for (const c of [cvMain, cvOver]) { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); c.style.width = W + 'px'; c.style.height = H + 'px'; }
    invalidate();
  }
  window.addEventListener('resize', resize);

  function toast(msg, ms = 2600, key = msg) {
    let t = [...toasts.children].find((x) => x.dataset.key === key);
    if (t) { t.textContent = msg; clearTimeout(t._timer); t.classList.remove('out'); }
    else {
      t = el('div', { class: 'toast' }, msg); t.dataset.key = key; toasts.append(t);
      while (toasts.children.length > 3) toasts.firstChild.remove();
    }
    t._timer = setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
  }

  // ---------- вид ----------
  const toWorld = (sx, sy) => [(sx - S.view.x) / S.view.z, (sy - S.view.y) / S.view.z];
  const toScreen = (wx, wy) => [wx * S.view.z + S.view.x, wy * S.view.z + S.view.y];
  let viewSaveT = 0;
  function viewChanged(byUser = true) {
    if (byUser && flyRaf) { cancelAnimationFrame(flyRaf); flyRaf = 0; } // сами двигаем доску — переезд «глаза» прерываем
    if (byUser && S.follow) { S.follow = null; renderStatus(); }
    invalidate(); updateSelBar();
    clearTimeout(viewSaveT);
    viewSaveT = setTimeout(() => { viewByPage[S.page] = { ...S.view }; LS.set('views:' + room, viewByPage); }, 400);
    sendView();
  }
  function zoomAt(sx, sy, factor) {
    const z = clamp(S.view.z * factor, Math.min(ZMIN, S.view.z), ZMAX); // ниже 2% можно оказаться только через «Показать всё», и оттуда не отдаляем дальше
    const [wx, wy] = toWorld(sx, sy);
    S.view.z = z; S.view.x = sx - wx * z; S.view.y = sy - wy * z;
    viewChanged(); renderZoom();
  }
  function fitRect(x0, y0, x1, y1, maxZ = 2) {
    const pad = 60;
    const z = clamp(Math.min((W - pad * 2) / Math.max(1, x1 - x0), (H - pad * 2 - 60) / Math.max(1, y1 - y0)), 1e-4, maxZ); // весь лист виден всегда, даже если для этого нужно меньше 2%
    S.view.z = z; S.view.x = W / 2 - ((x0 + x1) / 2) * z; S.view.y = (H + 50) / 2 - ((y0 + y1) / 2) * z;
  }
  function fitContent() {
    const a = pageItems();
    if (!a.length) { S.view = { x: W / 2, y: H / 3, z: 1 }; viewChanged(); renderZoom(); return; }
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const it of a) { const w = worldBox(it); b = [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])]; }
    fitRect(...b); viewChanged(); renderZoom();
  }

  // ---------- отрисовка ----------
  let dirtyMain = true, dirtyOver = true, rafId = 0;
  function invalidate(main = true) { if (main) dirtyMain = true; dirtyOver = true; if (!rafId) rafId = requestAnimationFrame(frame); }
  setAsyncLoad(() => { for (const it of items.values()) if (it.type === 'tex') { it._lb = null; } invalidate(); });
  let pendingAppend = [];
  const STATS = { full: 0, fullMs: 0, append: 0 };
  function frame() {
    rafId = 0;
    const fr0 = performance.now();
    try { frameBody(); } finally {
      const t=performance.now();
      if (penRec) penRec.frames.push([+fr0.toFixed(1), +(t - fr0).toFixed(2)]);
      if (t-fr0>50) hub.record('slow-frame',null,{ms:Math.round(t-fr0)});
      if (receivedInk) {
        hub.record('paint',receivedInk.link,{ink:receivedInk.ink,ms:Math.round(t-receivedInk.at)});
        receivedInk=null;
      }
    }
  }
  function frameBody() {
    if (dirtyMain) { dirtyMain = false; pendingAppend = []; STATS.full++; const t0 = performance.now(); renderMain(); STATS.fullMs += performance.now() - t0; }
    else if (pendingAppend.length) {
      const v = S.view; ctx.setTransform(DPR * v.z, 0, 0, DPR * v.z, DPR * v.x, DPR * v.y);
      STATS.append++;
      for (const id of pendingAppend) { const it = items.get(id); if (it && it.page === S.page && !hiddenByShade(it)) drawItem(ctx, it, null, v.z); }
      pendingAppend = [];
    }
    if (dirtyOver) { dirtyOver = false; renderOver(); placeSelBar(); placeVbar(); pvMaybeSend(); }
    if (mat && S.sel.size !== matSelN) { matSelN = S.sel.size; mat.selectionChanged(); }
  }
  var mat = null, matSelN = 0; // «Материалы» — панель создаётся ниже
  function renderMain() {
    const v = S.view;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawBackground(ctx, yMeta.get('bg') || 'grid', v, W, H);
    ctx.setTransform(DPR * v.z, 0, 0, DPR * v.z, DPR * v.x, DPR * v.y);
    const [vx0, vy0] = toWorld(0, 0), [vx1, vy1] = toWorld(W, H);
    const rv = remotePv.size ? remoteView() : {};
    for (let it of pageItems()) {
      if (S.hidden.has(it.id) || S.editingId === it.id || rv.hidden?.has(it.id) || hiddenByShade(it)) continue;
      if (it.type === 'shade') it = liveShade(it, rv);
      const ov = rv.ovById?.get(it.id) || (S.ov && S.ov.copy ? null : S.ov);
      const b = worldBox(it, ov || S.ov);
      if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
      drawItem(ctx, it, ov, v.z, S.pieces?.get(it.id) || rv.pieces?.get(it.id), pvCuts(it, rv));
    }
    if (S.ov && S.ov.copy) { // копия под курсором, оригинал остаётся на месте
      ctx.globalAlpha = 0.75;
      for (const it of pageItems()) if (S.ov.ids.has(it.id) && !hiddenByShade(it)) drawItem(ctx, it, S.ov, v.z);
      ctx.globalAlpha = 1;
    }
    updateSelBar(); updateBadges();
  }

  // ---------- эфемерное: курсоры, «живые» штрихи, лазер ----------
  const remoteCursors = new Map(); // peerId -> {x,y,page,name,color,t}
  let checkInk = 0;
  setInterval(() => {
    const now = Date.now();
    // A missing final packet has no later points to expose the gap. Announce
    // the length while the pen rests, without resending the whole stroke.
    if (gesture?.syncInk && !liveOut) hub.broadcast({ t: 'inkHead', sid: gesture.sid, peer: me.id, rev: gesture.rev, count: gesture.sent });
    for (const [id, l] of remoteLive) if (now - l.at > 30000) { remoteLive.delete(id); invalidate(false); }
    for (const [id, c] of remoteCursors) if (now - c.at > 1800) { remoteCursors.delete(id); invalidate(false); }
  }, 200);
  const peersById = new Map();
  hub.on('ephemeral', (o, link) => {
    switch (o.t) {
      case 'hello':
        peersById.set(o.id, { ...peersById.get(o.id), ...o });
        if (o.indexedInk && hub.isPrimary(link)) gesture?.syncInk?.(link);
        break;
      case 'routeChanged':
        if (link.remote?.indexedInk) gesture?.syncInk?.(link);
        break;
      case 'bye':
        if (changesCanvas(remotePv.get(o.id))) invalidate();
        remotePv.delete(o.id); remoteCursors.delete(o.id);
        // Keep unfinished ink across a route change until the saved stroke arrives.
        if (S.follow === o.id) S.follow = null;
        break;
      case 'cur':
        if (o.laser && Array.isArray(o.trail) && o.trail.length <= 256 && o.trail.length % 4 === 0 && o.trail.every(Number.isFinite)) {
          for (let i = 0; i < o.trail.length; i += 4) rememberLaserSegment(o.page, ...o.trail.slice(i, i + 4));
        }
        if (o.hide || !o.laser) remoteCursors.delete(o.id);
        else remoteCursors.set(o.id, { ...o, at: Date.now() });
        break;
      case 'inkHead': {
        if (items.has(o.sid) || liveEnded.has(o.sid) || !Number.isSafeInteger(o.count) || o.count <= 0) return;
        const l = remoteLive.get(o.sid);
        if (l && l.rev > o.rev) return;
        if (l) l.at = Date.now();
        const first = l?.runs[0];
        const from = l?.rev === o.rev && first?.start === 0 ? first.points.length : 0;
        if (from < o.count) link.sendJSON({ t: 'inkNeed', to: o.peer, sid: o.sid, rev: o.rev, from });
        return;
      }
      case 'inkNeed':
        if (o.to === me.id && gesture?.syncInk && gesture.sid === o.sid && Number.isSafeInteger(o.from) && o.from >= 0)
          gesture.syncInk(link, o.rev === gesture.rev ? o.from : 0);
        break;
      case 'live':
      case 'inkSync': {
        if (liveEnded.has(o.sid) || items.has(o.sid) || !Array.isArray(o.pts) || !o.pts.length || o.pts.length % 3) return;
        const rev = o.rev || 0;
        let l = remoteLive.get(o.sid);
        if (!l || rev > l.rev) {
          l = { ...o, rev, runs: [], next: 0 }; remoteLive.set(o.sid, l);
        }
        if (rev !== l.rev) return;
        const start = o.from ?? l.next;
        if (!Number.isSafeInteger(start) || start < 0 || !insertInk(l.runs, start, o.pts)) return;
        if (o.page===S.page && Number.isSafeInteger(o.ink)) receivedInk ||= {link,ink:o.ink,at:performance.now()};
        const end = start + o.pts.length / 3;
        l.at = Date.now();
        if (Number.isSafeInteger(o.from) && (l.runs[0].start !== 0 || l.runs.length > 1) && !l.repairTimer) {
          // Give a late copy time to fill the gap before asking the writer.
          l.repairTimer = setTimeout(() => {
            l.repairTimer = 0;
            if (remoteLive.get(o.sid) !== l || (l.runs[0].start === 0 && l.runs.length === 1)) return;
            link.sendJSON({ t: 'inkNeed', to: o.peer, sid: o.sid, rev, from: l.runs[0].start ? 0 : l.runs[0].points.length });
          }, 80);
        }
        if (end > l.next) {
          l.next = end;
          notePeerActivity(o.peer, o.page, o.sid, o.pts);
        }
        break;
      }
      case 'liveEnd':
        if (liveEnded.has(o.sid)) return;
        if (!o.committed || items.has(o.sid)) finishRemoteInk(o.sid);
        else {
          // A fast route can deliver pen-up before the last points or the
          // document. Keep accepting indexed points until the stroke exists.
          waitingForInk.add(o.sid);
          if (waitingForInk.size > 500) waitingForInk.delete(waitingForInk.values().next().value);
          if (!checkInk) checkInk = setTimeout(() => {
            checkInk = 0;
            if (waitingForInk.size) hub.resync();
            waitingForInk.clear();
          }, 180);
        }
        break;
      case 'view': {
        const p = peersById.get(o.id); if (p) p.view = o;
        if (S.follow === o.id) goToPeer(o);
        break;
      }
      case 'summon': applyPeerView(o.view); break;
      case 'pv': pvReceive(o); return;
    }
    invalidate(false);
  });
  // ---------- процесс собеседника вживую: выделение, перенос, растяжение, фигуры, ластик, текст ----------
  const PV_COLOR = '#f76707';
  const clean = (it) => { const o = {}; for (const k in it) if (k[0] !== '_') o[k] = it[k]; o.id = it.id; return o; };
  function pvSnapshot() {
    const o = {};
    const g = gesture;
    if (S.sel.size) o.sel = [...S.sel];
    if (S.ov) o.ov = { ...S.ov, ids: [...S.ov.ids] };
    if (g && g.pvMarq) o.marq = g.pvMarq().map((v) => Math.round(v * 10) / 10);
    const tmp = [], hid = [];
    if (g && g.pvTmp) tmp.push(...g.pvTmp());
    if (g && ((g.pvTmp && tmp.length) || g.isEraser) && S.hidden.size) hid.push(...S.hidden);
    if (g && g.pvEraser) { const e = g.pvEraser(); if (e && e.pts.length) o.er = e; }
    if (editorOpen && editorOpen.pv) { const e = editorOpen.pv(); tmp.push(...e.tmp); hid.push(...e.hidden); }
    if (poly && poly.pts.length) {
      const P = [...poly.pts, poly.cur]; let x0 = Infinity, y0 = Infinity; for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); }
      tmp.push({ id: '_pvp', type: 'poly', x: x0, y: y0, s: 1, color: poly.color, size: poly.size, closed: false, pts: P.map(([x, y]) => [x - x0, y - y0]) });
    }
    if (tmp.length) o.tmp = tmp.map(clean);
    if (hid.length) o.hid = hid;
    return o;
  }
  let pvLast = '', pvSentAt = 0, pvTimer = 0;
  function pvMaybeSend() {
    const snap = pvSnapshot(); const empty = !Object.keys(snap).length;
    const key = empty ? '' : JSON.stringify(snap);
    const now = performance.now();
    if (key === pvLast && (empty || now - pvSentAt < 1500)) return; // без изменений; раз в 1,5 с — «я тут»
    if (now - pvSentAt < 40) { if (!pvTimer) pvTimer = setTimeout(() => { pvTimer = 0; pvMaybeSend(); }, 40 - (now - pvSentAt)); return; }
    pvLast = key; pvSentAt = now;
    hub.broadcast({ t: 'pv', id: me.id, page: S.page, ...snap });
  }
  setInterval(pvMaybeSend, 250);
  // приём: состояние каждого собеседника
  var remotePv = new Map(); // (var — наблюдатель за доской может сработать раньше этой строки) peerId -> {page, sel, ov, marq, tmp, hid, er, at}
  function changesCanvas(pv) {
    return !!(pv && pv.page === S.page && (pv.hid.size || pv.er || (pv.ov && !pv.ov.copy)));
  }
  function pvReceive(o) {
    const prev = remotePv.get(o.id);
    if (!o.sel && !o.ov && !o.marq && !o.tmp && !o.hid && !o.er) { remotePv.delete(o.id); invalidate(changesCanvas(prev)); return; }
    const st = { page: o.page, sel: o.sel || null, marq: o.marq || null, tmp: o.tmp || null, hid: new Set(o.hid || []), at: Date.now(),
      ov: o.ov ? { ...o.ov, ids: new Set(o.ov.ids) } : null, er: null };
    if (o.er && o.page === S.page) { // точный ластик: повторяем стирание по его точкам (вырезы и задетые объекты)
      let er = prev && prev.er && prev.er.sid === o.er.sid ? prev.er : { sid: o.er.sid, n: 0, st: preciseState() };
      const P = o.er.pts;
      for (let i = er.n; i < P.length; i++) { const [x, y, r] = P[i]; er.st.r = r; preciseStep(er.st, i ? P[i - 1] : P[i], P[i]); }
      er.n = P.length; st.er = er;
    }
    remotePv.set(o.id, st); invalidate(changesCanvas(prev) || changesCanvas(st));
  }
  // забытое состояние (связь оборвалась посреди действия) — убираем через 4 с тишины
  setInterval(() => {
    const now = Date.now();
    for (const [k,v] of remotePv) if (now-v.at>4000) { remotePv.delete(k); invalidate(changesCanvas(v)); }
  },1000);
  // что из чужих действий касается рисования на этом листе
  function remoteView() {
    let hidden = null, pieces = null, ovById = null, cuts = null;
    for (const v of remotePv.values()) {
      if (v.page !== S.page) continue;
      for (const id of v.hid) (hidden ||= new Set()).add(id);
      if (v.er) { for (const id of v.er.st.hidden) (hidden ||= new Set()).add(id); if (v.er.st.ids.size) (cuts ||= []).push(v.er.st); }
      if (v.ov && !v.ov.copy) for (const id of v.ov.ids) (ovById ||= new Map()).set(id, v.ov);
    }
    return { hidden, pieces, ovById, cuts };
  }

  // Где собеседник сейчас пишет: рамка его последней линии (обновляется, пока он пишет)
  const peerAct = new Map(); // peerId -> { page, sid, x0, y0, x1, y1, t }
  // Плавный переезд камеры (без рывка), масштаб — какой задан
  var flyRaf = 0; // var: viewChanged может сработать раньше этой строки
  function flyTo(v, ms = 260) {
    cancelAnimationFrame(flyRaf);
    const v0 = { ...S.view }, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      // масштаб меняем «по-логарифмически» — приближение/отдаление выглядит равномерным
      const z = Math.exp(Math.log(v0.z) + (Math.log(v.z) - Math.log(v0.z)) * e);
      // точка, которую ставим в центр, тоже едет плавно
      const c0 = [(W / 2 - v0.x) / v0.z, (H / 2 - v0.y) / v0.z], c1 = [(W / 2 - v.x) / v.z, (H / 2 - v.y) / v.z];
      const cx = c0[0] + (c1[0] - c0[0]) * e, cy = c0[1] + (c1[1] - c0[1]) * e;
      S.view = { z, x: W / 2 - cx * z, y: H / 2 - cy * z };
      invalidate(); renderZoom();
      if (k < 1) flyRaf = requestAnimationFrame(step); else { flyRaf = 0; viewChanged(false); }
    };
    flyRaf = requestAnimationFrame(step);
  }
  // «Глаз»: то, что собеседник начал рисовать или добавил, — у меня по центру.
  // Пока он пишет в середине моего экрана, камера стоит (иначе на каждой букве экран дёргался бы).
  // box — рамка добавленного (картинка): если не помещается при моём масштабе — отдаляемся ровно настолько, чтобы поместилась.
  function followCenter(x, y, box) {
    let z = S.view.z;
    if (box) { const fit = Math.min((W - 160) / Math.max(1, box[2] - box[0]), (H - 260) / Math.max(1, box[3] - box[1])); if (fit < z) z = clamp(fit, ZMIN, ZMAX); }
    const [sx, sy] = toScreen(x, y);
    const inCenter = sx > W * 0.3 && sx < W * 0.7 && sy > H * 0.3 && sy < H * 0.7;
    if (inCenter && z === S.view.z && !box) return;
    if (box && z === S.view.z) { const [a1, b1] = toScreen(box[0], box[1]), [a2, b2] = toScreen(box[2], box[3]); if (inCenter && a1 > 60 && b1 > 110 && a2 < W - 60 && b2 < H - 90) return; }
    flyTo({ z, x: W / 2 - x * z, y: H / 2 - y * z });
  }
  function notePeerActivity(id, page, sid, pts) {
    if (!id || !pts || pts.length < 3) return;
    let a = peerAct.get(id);
    if (!a || a.sid !== sid || a.page !== page) {
      a = { page, sid, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; peerAct.set(id, a);
      if (S.follow === id && page === S.page) { followCenter(pts[0], pts[1]); a.t = Date.now(); for (let i = 0; i + 2 < pts.length; i += 3) { a.x0 = Math.min(a.x0, pts[i]); a.x1 = Math.max(a.x1, pts[i]); a.y0 = Math.min(a.y0, pts[i + 1]); a.y1 = Math.max(a.y1, pts[i + 1]); } return; }
    }
    for (let i = 0; i + 2 < pts.length; i += 3) { a.x0 = Math.min(a.x0, pts[i]); a.x1 = Math.max(a.x1, pts[i]); a.y0 = Math.min(a.y0, pts[i + 1]); a.y1 = Math.max(a.y1, pts[i + 1]); }
    a.t = Date.now();
    // режим «глаз»: собеседник пишет за краем моего экрана — плавно переезжаем туда (масштаб свой)
    if (S.follow === id && page === S.page) {
      const lx = pts[pts.length - 3], ly = pts[pts.length - 2]; const [sx, sy] = toScreen(lx, ly);
      if (sx < 40 || sx > W - 40 || sy < 90 || sy > H - 90) { const p = peersById.get(id); goToPeer(p?.view || { id, page, x0: lx, y0: ly, x1: lx, y1: ly }); }
    }
  }
  // «Глаз»: переносимся к собеседнику, масштаб оставляем свой. Отдаляем, только если то,
  // где он сейчас пишет, не помещается на мой экран при моём масштабе — и ровно настолько, чтобы поместилось.
  function goToPeer(o) {
    if (!o) return;
    if (o.page && o.page !== S.page && yPages.has(o.page)) setPage(o.page, true);
    let z = S.view.z, cx = (o.x0 + o.x1) / 2, cy = (o.y0 + o.y1) / 2;
    const a = peerAct.get(o.id);
    if (a && a.page === S.page && Date.now() - a.t < 15000 && isFinite(a.x0)) {
      cx = (a.x0 + a.x1) / 2; cy = (a.y0 + a.y1) / 2;
      const fit = Math.min((W - 120) / Math.max(1, a.x1 - a.x0), (H - 220) / Math.max(1, a.y1 - a.y0));
      if (fit < z) z = clamp(fit, ZMIN, ZMAX);
    }
    S.view = { z, x: W / 2 - cx * z, y: H / 2 - cy * z };
    invalidate(); renderZoom();
  }
  function applyPeerView(o) {
    if (o.page && o.page !== S.page && yPages.has(o.page)) setPage(o.page, true);
    const z = clamp(Math.min(W / (o.x1 - o.x0), H / (o.y1 - o.y0)), 1e-4, ZMAX); // показываем ровно то, что видит собеседник
    S.view = { z, x: W / 2 - ((o.x0 + o.x1) / 2) * z, y: H / 2 - ((o.y0 + o.y1) / 2) * z };
    invalidate(); renderZoom();
  }
  let viewSendT = 0;
  function viewMsg() { const [x0, y0] = toWorld(0, 0), [x1, y1] = toWorld(W, H); return { t: 'view', id: me.id, page: S.page, x0, y0, x1, y1 }; }
  function sendView() {
    if (viewSendT) return;
    viewSendT = setTimeout(() => { viewSendT = 0; hub.broadcast(viewMsg()); }, 120);
  }
  let cursorTimer = 0, pendingCursor = null;
  const laserSegments = [], outgoingTrail = [];
  let laserPress = null;
  function rememberLaserSegment(page, x0, y0, x1, y1) {
    laserSegments.push({ page, x0, y0, x1, y1, time: performance.now() });
  }
  function extendTrail(e, finish = false) {
    let [x, y] = toWorld(e.clientX, e.clientY);
    const { last } = laserPress;
    if (last) {
      const distance = Math.hypot(x - last[0], y - last[1]) * S.view.z;
      if (!distance || (!finish && distance < 1.5)) return;
      const dt = Math.max(1, e.timeStamp - laserPress.time);
      const blend = finish ? 1 : Math.max(1 - Math.exp(-dt / 20), 1 - 4 / distance);
      x = last[0] + (x - last[0]) * blend;
      y = last[1] + (y - last[1]) * blend;
    }
    laserPress.time = e.timeStamp;
    showLaser(...toScreen(x, y));
    const segment = [...(last || [x, y]), x, y];
    rememberLaserSegment(S.page, ...segment);
    outgoingTrail.push(...segment);
    laserPress.last = [x, y];
    if (outgoingTrail.length >= 256) flushPointer();
  }
  function flushPointer() {
    clearTimeout(cursorTimer); cursorTimer = 0;
    if (pendingCursor) {
      if (outgoingTrail.length) pendingCursor.trail = outgoingTrail.splice(0);
      hub.broadcast(pendingCursor);
      pendingCursor = null;
    }
  }
  function sendPointerPosition(x, y) {
    pendingCursor = { t: 'cur', id: me.id, page: S.page, x, y, laser: true };
    if (!cursorTimer) cursorTimer = setTimeout(flushPointer, 40);
  }

  function paintLaserTrail(ctx) {
    if (!laserSegments.length) return;
    const now = performance.now(), life = 800;
    let first = 0;
    while (first < laserSegments.length && now - laserSegments[first].time >= life) first++;
    laserSegments.splice(0, first);
    if (!laserSegments.length) return;
    ctx.save(); ctx.lineCap = 'round'; ctx.strokeStyle = ctx.fillStyle = '#ff7a88';
    ctx.lineWidth = 3.6; ctx.shadowColor = '#ff486c'; ctx.shadowBlur = 9 * DPR;
    for (const s of laserSegments) {
      if (s.page !== S.page) continue;
      ctx.globalAlpha = 1 - (now - s.time) / life;
      const [x, y] = toScreen(s.x0, s.y0);
      ctx.beginPath();
      if (s.x0 === s.x1 && s.y0 === s.y1) { ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fill(); }
      else { ctx.moveTo(x, y); ctx.lineTo(...toScreen(s.x1, s.y1)); ctx.stroke(); }
    }
    ctx.restore(); invalidate(false);
  }

  function paintLaser(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.PI / 4);
    ctx.lineCap = 'round';
    const segment = (from, to, width, color) => {
      ctx.beginPath(); ctx.moveTo(0, from); ctx.lineTo(0, to);
      ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke();
    };
    segment(0, -21, 4.5, '#fff');
    segment(-4, -21, 2.8, '#45516b');
    ctx.shadowColor = '#ff486c'; ctx.shadowBlur = 4 * DPR;
    segment(0, -4, 3, '#ff697d');
    ctx.restore();
  }
  let laserPoint = null, laserHeartbeat = 0, touchLaserTimeout = 0, laserReturnTool = 'pen';
  function sendLaser() {
    if (laserPoint) sendPointerPosition(...toWorld(...laserPoint));
  }
  function showLaser(sx, sy) {
    clearTimeout(touchLaserTimeout);
    laserPoint = [sx, sy];
    sendLaser();
    if (!laserHeartbeat) laserHeartbeat = setInterval(sendLaser, 650);
    invalidate(false);
  }
  function hideLaser() {
    laserPress = null;
    if (!laserPoint) return;
    flushPointer();
    clearTimeout(touchLaserTimeout); clearInterval(laserHeartbeat); laserHeartbeat = 0;
    laserPoint = null; pendingCursor = null;
    hub.broadcast({ t: 'cur', id: me.id, hide: true });
    invalidate(false);
  }

  // Transmit new key points independently of the canvas refresh rate. A full
  // checkpoint is only needed when a route joins or the shape is replaced.
  let liveOut = null, liveTimer = 0;
  function flushInk() {
    clearTimeout(liveTimer); liveTimer = 0;
    if (liveOut) hub.broadcast(liveOut);
    liveOut = null;
  }
  function inkPacket(g, from, type) {
    return { t: type, sid: g.sid, rev: g.rev, from, peer: me.id, page: g.page,
      color: g.color, size: g.size, kind: g.kind, thin: 0, v: 2, pts: [] };
  }
  function packPoints(out, pts, start, end) {
    for (let i = start; i < end; i++) {
      const [x,y,p] = pts[i];
      out.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100);
    }
  }
  function liveSend(g, pts) {
    for (let i = 0; i < pts.length;) {
      if (!liveOut) {
        // A little overlap repairs a lost frame without a network round trip.
        const tail = g.tail || [];
        liveOut = inkPacket(g, g.sent - tail.length / 3, g.rev ? 'inkSync' : 'live');
        liveOut.pts.push(...tail);
      }
      const count = Math.min(128 - liveOut.pts.length / 3, pts.length - i);
      packPoints(liveOut.pts, pts, i, i + count);
      g.sent += count; i += count;
      g.tail = liveOut.pts.slice(-12);
      if (liveOut.pts.length >= 384) flushInk();
    }
    if (liveOut && !liveTimer) liveTimer = setTimeout(flushInk, 10);
  }
  function replaceInk(g, pts) {
    liveOut = null; // keep the existing send deadline during continuous Shift movement
    g.rev++; g.sent = 0; g.tail = null;
    liveSend(g, pts);
  }
  function liveEnd(g, committed = false) {
    flushInk();
    hub.broadcast({ t: 'liveEnd', sid: g.sid, indexed: true, committed });
  }

  function renderOver() {
    const v = S.view;
    octx.setTransform(DPR, 0, 0, DPR, 0, 0);
    octx.clearRect(0, 0, W, H);
    octx.setTransform(DPR * v.z, 0, 0, DPR * v.z, DPR * v.x, DPR * v.y);
    // чужие живые штрихи
    for (const l of remoteLive.values()) {
      if (l.page !== S.page) continue;
      octx.fillStyle = l.color; octx.globalAlpha = l.kind === 'hl' ? MARKER_ALPHA : 1;
      for (const run of l.runs) paintInk(octx, l, run.points, true);
    }
    octx.globalAlpha = 1;
    const g = gesture;
    // собеседник: то, что он сейчас рисует, тянет, печатает
    for (const pv of remotePv.values()) {
      if (pv.page !== S.page) continue;
      if (pv.tmp) for (const it of pv.tmp) { try { drawItem(octx, it, null, v.z); } catch {} }
      if (pv.ov && pv.ov.copy) { octx.globalAlpha = 0.75; for (const id of pv.ov.ids) { const it = items.get(id); if (it) drawItem(octx, it, pv.ov, v.z); } octx.globalAlpha = 1; }
    }
    if (g && g.drawOver) g.drawOver(octx);
    drawPolyPreview(octx);
    // выделение
    octx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // большой ластик: браузер не умеет курсор больше 128 точек, поэтому круг рисуем сами, ровно по месту стирания
    if (bigEraser() && lastPtr && lastPtr.kind !== 'touch') {
      const r = eraserRadius(), x = lastPtr.sx, y = lastPtr.sy;
      octx.save(); octx.beginPath(); octx.arc(x, y, r, 0, Math.PI * 2);
      octx.fillStyle = 'rgba(255,255,255,.55)'; octx.fill(); octx.lineWidth = 3; octx.strokeStyle = '#fff'; octx.stroke();
      octx.lineWidth = 1.2; octx.strokeStyle = '#495057'; octx.stroke();
      if (prefs.eraserPrecise) { octx.beginPath(); octx.arc(x, y, 1.5, 0, Math.PI * 2); octx.fillStyle = '#495057'; octx.fill(); }
      octx.restore();
    }
    { const nav = activeNav(); if (nav) nav.drawOver(octx); }
    // выделение собеседника — оранжевым, без ручек
    for (const pv of remotePv.values()) {
      if (pv.page !== S.page) continue;
      octx.save(); octx.strokeStyle = PV_COLOR; octx.lineWidth = 1.5;
      if (pv.sel) {
        let bb = null;
        for (const id of pv.sel) {
          let it = items.get(id);
          if (pv.hid.has(id)) it = pv.tmp && pv.tmp.find((t) => t.id === id); // правит форму — рамка идёт за новой формой
          if (!it) continue;
          const w = worldBox(it, pv.ov); const [a1, b1] = toScreen(w[0], w[1]), [a2, b2] = toScreen(w[2], w[3]);
          bb = bb ? [Math.min(bb[0], a1), Math.min(bb[1], b1), Math.max(bb[2], a2), Math.max(bb[3], b2)] : [a1, b1, a2, b2];
        }
        if (bb) { // по пикселям — линия всегда чёткая, не дрожит при движении
          const q = (v) => Math.round(v) + 0.5; const L = q(bb[0] - 6), T = q(bb[1] - 6), R = q(bb[2] + 6), B = q(bb[3] + 6);
          octx.lineWidth = 1.2; octx.setLineDash([5, 4]); octx.strokeRect(L, T, R - L, B - T); octx.setLineDash([]);
        }
      }
      if (pv.marq) {
        const [a1, b1] = toScreen(pv.marq[0], pv.marq[1]), [a2, b2] = toScreen(pv.marq[2], pv.marq[3]);
        octx.fillStyle = 'rgba(247,103,7,0.08)'; octx.fillRect(a1, b1, a2 - a1, b2 - b1); octx.lineWidth = 1; octx.strokeRect(a1, b1, a2 - a1, b2 - b1);
      }
      octx.restore();
    }
    // окно «Фигуры» открыто сразу после рисования: мягко подсвечиваем фигуру, которую поменяют толщина и цвет
    if (S.justDrawn && popOpen('shapes')) {
      const jd = justDrawnItem();
      if (jd && !S.sel.has(jd.id)) {
        const b = worldBox(jd), [x0, y0] = toScreen(b[0], b[1]), [x1, y1] = toScreen(b[2], b[3]), P = 7;
        octx.save(); octx.fillStyle = 'rgba(76, 110, 245, .07)'; octx.strokeStyle = 'rgba(76, 110, 245, .6)'; octx.lineWidth = 1.5; octx.setLineDash([5, 4]);
        octx.beginPath(); octx.roundRect(x0 - P, y0 - P, x1 - x0 + 2 * P, y1 - y0 + 2 * P, 8); octx.fill(); octx.stroke(); octx.restore();
      }
    }
    if (S.sel.size && !(g && g.hideSel)) {
      const bb = selectionBox();
      octx.strokeStyle = '#4c6ef5'; octx.lineWidth = 1;
      // несколько объектов — одна общая рамка вокруг всего, без рамки у каждого
      const smo = shapeSel();
      if (smo) { if (!S.ov) drawShapeOverlay(octx, smo.it, smo.k, S.hoverShape); } // правка формы: без рамки, только вершины
      else if (bb) {
        const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]);
        const P = selPad();
        octx.setLineDash([5, 4]); octx.strokeRect(x0 - P, y0 - P, x1 - x0 + 2 * P, y1 - y0 + 2 * P); octx.setLineDash([]);
        const lineSel = S.sel.size === 1 && ['line', 'arrow'].includes(items.get([...S.sel][0])?.type);
        handles(bb).forEach((h, i) => {
          if (!h) return; const [hx, hy] = h;
          if (i < 4) { octx.fillStyle = '#fff'; octx.fillRect(hx - 3.5, hy - 3.5, 7, 7); octx.strokeRect(hx - 3.5, hy - 3.5, 7, 7); return; } // небольшие квадратики: здесь размер, чуть снаружи — поворот
          if (!lineSel && (i % 2 === 0 ? x1 - x0 : y1 - y0) < 26) return; // на короткой стороне палочку не рисуем, но тянуть за сторону можно
          const w = i % 2 === 0 ? 16 : 6, hh = i % 2 === 0 ? 6 : 16;
          octx.fillStyle = '#4c6ef5'; octx.strokeStyle = '#fff'; octx.lineWidth = 1.5; // палочки залиты — сразу видно, за что тянуть
          octx.beginPath(); octx.roundRect(hx - w / 2, hy - hh / 2, w, hh, 3); octx.fill(); octx.stroke();
          octx.strokeStyle = '#4c6ef5'; octx.lineWidth = 1;
        });
        const es = !S.ov && editSel(); if (es) drawEditHandles(octx, es);
      }
    }
    if (g && g.drawScreen) g.drawScreen(octx);
    paintLaserTrail(octx);
    if (laserPoint) paintLaser(octx, ...laserPoint);
    for (const c of remoteCursors.values()) {
      if (c.page !== S.page) continue;
      const [x, y] = toScreen(c.x, c.y);
      paintLaser(octx, x, y);
    }
  }

  // ---------- страницы ----------
  function setPage(id, silent) {
    if (!id || !yPages.has(id) || yPages.get(id).get('deletedAt')) return;
    holdingScale?.();
    hideLaser();
    closeEditors(true);
    if (S.page && S.pageShown) viewByPage[S.page] = { ...S.view }; // лист ещё не показывали (ждали листов собеседника) — его вид не запоминаем
    S.page = id; S.pageShown = true; S.sel.clear();
    S.view = viewByPage[id] ? { ...viewByPage[id] } : { x: W / 2, y: H / 3, z: 1 };
    LS.set('lastPage:' + room, id);
    renderPages(); renderZoom(); invalidate();
    hub.resync(200); // перешли на лист — заодно сверяемся с собеседником: всё ли у нас есть
    if (!silent) viewChanged(false); else sendView();
  }
  function addPage(name, afterId) {
    const ps = pages(); const id = 'p' + uid();
    let order = (ps.length ? ps[ps.length - 1].order : 0) + 1;
    const i = afterId ? ps.findIndex((p) => p.id === afterId) : -1;
    if (i >= 0) order = ps[i + 1] ? (ps[i].order + ps[i + 1].order) / 2 : ps[i].order + 1;
    const used = new Set(ps.map((p) => p.name)); let n = ps.length + 1; while (used.has('Лист ' + n)) n++;
    doc.transact(() => { const m = new Y.Map(); m.set('name', name || 'Лист ' + n); m.set('order', order); yPages.set(id, m); }, NOUNDO);
    setPage(id);
    return id;
  }
  function deletePage(id = S.page) {
    const p = pages().find((x) => x.id === id); if (!p) return;
    let spare = null;
    doc.transact(() => {
      yPages.get(id).set('deletedAt', Date.now());
      if (!pages().length || pages().every((x) => x.id === id)) { spare = 'p' + uid(); const m = new Y.Map(); m.set('name', 'Лист 1'); m.set('order', p.order + 1); yPages.set(spare, m); }
    }, NOUNDO);
    pageListCache = null;
    if (S.page === id) setPage(pages()[0].id);
    undoBar(`«${p.name}» удалён`, () => hardDeletePage(id), () => {
      doc.transact(() => {
        yPages.get(id)?.delete('deletedAt');
        if (spare && yPages.get(spare) && !pageItems(spare).length) yPages.delete(spare);
      }, NOUNDO);
      pageListCache = null; setPage(id);
    });
  }
  function hardDeletePage(id) {
    if (!yPages.get(id)?.get('deletedAt')) return;
    doc.transact(() => { for (const it of [...items.values()]) if (it.page === id) yItems.delete(it.id); yPages.delete(id); }, NOUNDO);
  }
  function duplicatePage(id) {
    const p = pages().find((x) => x.id === id); if (!p) return;
    const src = pageItems(id);
    const nid = addPage(p.name.slice(0, 32) + ' (копия)', id);
    act(() => cloneItems(src, () => ({ page: nid })));
    setPage(nid);
  }
  function movePage(id, dir) {
    const ps = pages(); const i = ps.findIndex((p) => p.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= ps.length) return;
    doc.transact(() => { const a = yPages.get(ps[i].id), b = yPages.get(ps[j].id); const t = a.get('order'); a.set('order', b.get('order')); b.set('order', t); }, NOUNDO);
  }
  function renamePageInline(id) {
    const tab = pagesBox.querySelector(`[data-page="${id}"]`); if (!tab) return;
    const p = pages().find((x) => x.id === id);
    const inp = el('input', { class: 'page-inp', value: p.name, maxlength: 30 });
    tab.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const save = (ok) => {
      if (done) return; done = true;
      const v = inp.value.trim().slice(0, 30);
      if (ok && v && v !== p.name) doc.transact(() => yPages.get(id)?.set('name', v), NOUNDO); else renderPages();
    };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') save(true); if (e.key === 'Escape') save(false); });
    inp.addEventListener('blur', () => save(true));
  }
  function pageMenu(id, x, y) {
    const ps = pages(); const i = ps.findIndex((p) => p.id === id);
    const item = (ic, label, f, opts = {}) => el('button', { class: 'mi' + (opts.danger ? ' danger' : ''), disabled: opts.disabled, onclick: () => { closePopovers(); f(); } },
      el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: ICONS[ic] || '' }), label), opts.hint ? el('span', { class: 'hint' }, opts.hint) : null);
    popoverAt(x, y, [
      el('div', { class: 'mh' }, ps[i]?.name || 'Лист'),
      item('pen', 'Переименовать', () => renamePageInline(id)),
      item('copy', 'Дублировать лист', () => duplicatePage(id)),
      item('plus', 'Новый лист после этого', () => addPage(null, id)),
      item('left', 'Сдвинуть влево', () => movePage(id, -1), { disabled: i <= 0 }),
      item('right', 'Сдвинуть вправо', () => movePage(id, 1), { disabled: i >= ps.length - 1 }),
      item('broom', 'Очистить лист', () => { const its = pageItems(id); if (!its.length) return; act(() => { for (const it of its) yItems.delete(it.id); }); }),
      item('trash', 'Удалить лист', () => deletePage(id), { danger: true }),
    ]);
  }
  function scrollActiveTab() {
    const t = pagesBox.querySelector('.page.on');
    if (!t) return;
    const r = t.getBoundingClientRect(), box = pagesBox.getBoundingClientRect();
    const dx = r.left < box.left ? r.left - box.left : Math.max(0, r.right - box.right);
    const dy = r.top < box.top ? r.top - box.top : Math.max(0, r.bottom - box.bottom);
    pagesBox.scrollBy({ left: dx, top: dy, behavior: 'instant' });
  }
  function ensureFirstPage() {
    if (yPages.size === 0) doc.transact(() => { const m = new Y.Map(); m.set('name', 'Лист 1'); m.set('order', 1); yPages.set('p1', m); }, NOUNDO);
  }

  // ---------- замочки ----------
  const badges = el('div', { class: 'badges' });
  app.insertBefore(badges, topLeft);
  const badgeEls = new Map();
  // Закрытая шторка скрывает ответ для всех участников.
  setShadePeek(false);
  function hiddenByShade(it) {
    if (it.type === 'hw') return true; // старые метки сохраняются в данных, но больше не показываются
    if (it.type === 'shade') return false;
    const sh = shadesOf(it.page);
    if (sh.cov.has(it.id)) return true;
    // шторки, поставленные до этой версии, закрывают то, что лежит под ними
    const old = sh.old.filter((x) => x.z > it.z); if (!old.length) return false;
    const b = worldBox(it);
    return old.some((x) => { const q = worldBox(x); return b[0] >= q[0] - 1 && b[1] >= q[1] - 1 && b[2] <= q[2] + 1 && b[3] <= q[3] + 1; });
  }
  // Закрытые шторки листа считаем один раз, пока лист не изменился: иначе на большой доске
  // каждое движение ластика или мыши перебирало все объекты для каждого объекта и доска зависала
  const shadeInfo = new WeakMap();
  function shadesOf(page) {
    const a = pageItems(page); let r = shadeInfo.get(a);
    if (!r) {
      const closed = a.filter((x) => x.type === 'shade' && !x.open), cov = new Set();
      for (const x of closed) if (Array.isArray(x.cover)) for (const id of x.cover) cov.add(id);
      r = { cov, old: closed.filter((x) => !Array.isArray(x.cover)) }; shadeInfo.set(a, r);
    }
    return r;
  }
  // шторка на время перетаскивания едет вместе с ответом
  function liveShade(it, rv = {}) {
    if (!Array.isArray(it.cover)) return it;
    const ovOf = (id) => rv.ovById?.get(id) || (S.ov && !S.ov.copy && S.ov.ids?.has(id) ? S.ov : null);
    return it.cover.some((id) => ovOf(id)) ? fitShade(it, (i) => items.get(i), ovOf) : it;
  }
  function updateBadges() {
    const want = new Set();
    const [vx0, vy0] = toWorld(0, 0), [vx1, vy1] = toWorld(W, H);
    for (const it of pageItems()) {
      if (hiddenByShade(it)) continue;
      const isShade = it.type === 'shade';
      if (!isShade && (S.tool !== 'select' || !it.locked)) continue;
      if (isShade && it._empty) continue;
      const b = worldBox(isShade ? liveShade(it, remotePv.size ? remoteView() : {}) : it);
      if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
      const key = (isShade ? (it.open ? 'so:' : 'sc:') : 'l:') + it.id;
      want.add(key);
      let e = badgeEls.get(key);
      if (!e) {
        if (isShade) {
          const id = it.id;
          const toggle = (ev) => { ev.stopPropagation(); const cur = items.get(id); if (cur) act(() => setFields(id, { open: !cur.open })); };
          e = el('div', { class: 'shadebar' },
            el('button', { class: 'shb', onclick: toggle }, el('span', { class: 'ic', html: ICONS[it.open ? 'eyeOff' : 'eye'] }), it.open ? 'Скрыть ответ' : 'Показать ответ'),
            it.open ? el('button', { class: 'shb x', title: 'Убрать шторку', onclick: (ev) => { ev.stopPropagation(); act(() => yItems.delete(id)); } }, '×') : null);
        } else {
          e = el('button', { class: 'lockbadge', title: 'Закреплено. Нажмите, чтобы открепить', html: ICONS.lock });
          e.addEventListener('click', (ev) => { ev.stopPropagation(); const id = it.id; act(() => setFields(id, { locked: false })); S.sel = new Set([id]); invalidate(); });
        }
        e.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        badges.append(e); badgeEls.set(key, e);
      }
      if (isShade) {
        // над шторкой справа, чтобы кнопка не закрывала то, что под ней
        const [sx, sy] = toScreen(b[2], b[1]); const w = e.offsetWidth || 150;
        e.style.transform = `translate(${Math.round(clamp(sx - w, 4, W - w - 4))}px, ${Math.round(clamp(sy - 38, 4, H - 40))}px)`;
      } else {
        const [sx, sy] = toScreen(b[2], b[1]);
        e.style.transform = `translate(${Math.round(clamp(sx - 30, 4, W - 30))}px, ${Math.round(clamp(sy + 6, 4, H - 30))}px)`;
      }
    }
    for (const [id, e] of badgeEls) if (!want.has(id)) { e.remove(); badgeEls.delete(id); }
  }
  function hideAnswer() {
    requirePro('answer', () => {
      const bb = selectionBox(); if (!bb) return;
      const cover = [...S.sel].filter((i) => { const it = items.get(i); return it && it.type !== 'shade' && it.type !== 'hw'; }); if (!cover.length) return;
      const pad = 10 / S.view.z, id = uid();
      act(() => addItem({ id, type: 'shade', page: S.page, z: zTop(S.page), x: bb[0] - pad, y: bb[1] - pad, s: 1, w: bb[2] - bb[0] + 2 * pad, h: bb[3] - bb[1] + 2 * pad, pad, cover, open: false, locked: true }));
      S.sel = new Set(); invalidate();
      toast('Ответ скрыт', 2500);
    });
  }

  const INK_TOOLS = new Set(['pen', 'dpen', 'hl']);


  // ---------- выделение ----------
  function selectionBox(ov = S.ov) {
    let b = null;
    for (const id of S.sel) {
      const it = items.get(id); if (!it) continue;
      const w = worldBox(it, ov);
      b = b ? [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])] : w;
    }
    return b;
  }
  // 0–3 углы (пропорционально), 4–7 середины сторон (верх, право, низ, лево — растянуть по одной оси)
  // Отступ рамки: если у фигуры есть точки-вершины, рамка отходит дальше — углы рамки не налезают на вершины
  const selPad = () => { const e = editSel(); return !e || e.k === 'rot' ? 5 : e.k === 'line' ? 14 : 10; };
  // Поворот всего выделенного — как у фигур: зона чуть снаружи любого угла рамки (курсор-дуга). Ловить легко: до 34 px от угла.
  const ROT_ZONE = 34;
  function rotCornerAt(bb, x, y) {
    if (!bb || shapeSel() || editSel() || ![...S.sel].some((id) => { const it = items.get(id); return it && !it.locked; })) return -1;
    const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]); const P = selPad();
    const C = [[x0 - P, y0 - P], [x1 + P, y0 - P], [x1 + P, y1 + P], [x0 - P, y1 + P]], out = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = 0; k < 4; k++) {
      const [cx, cy] = C[k], dc = Math.hypot(x - cx, y - cy);
      if (dc > 4 && dc < ROT_ZONE && (x - cx) * out[k][0] > -6 && (y - cy) * out[k][1] > -6) return k;
    }
    return -1;
  }
  // Повернуть объект на угол th (радианы, по часовой) вокруг точки C (мир)
  function rotateFields(it, th, C) {
    const c = Math.cos(th), si = Math.sin(th), deg = th * 180 / Math.PI;
    const R = ([x, y]) => [C[0] + (x - C[0]) * c - (y - C[1]) * si, C[1] + (x - C[0]) * si + (y - C[1]) * c];
    const s = it.s || 1;
    const rebase = (W) => { let x0 = Infinity, y0 = Infinity; for (const [x, y] of W) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); } return [x0, y0]; };
    if (it.type === 'stroke') {
      const q = it.q || 10; const P = decodePts(it).map(([px, py, pr]) => [...R([it.x + px * s, it.y + py * s]), pr]);
      let [x0, y0] = rebase(P); x0 = Math.floor(x0 * q) / q; y0 = Math.floor(y0 * q) / q;
      return { x: x0, y: y0, pts: encodePts(P.map(([x, y, pr]) => [(x - x0) / s, (y - y0) / s, pr]), q) };
    }
    if (it.type === 'poly') { const P = it.pts.map(([px, py]) => R([it.x + px * s, it.y + py * s])); const [x0, y0] = rebase(P); return { x: x0, y: y0, pts: P.map(([x, y]) => [(x - x0) / s, (y - y0) / s]) }; }
    if (it.type === 'line' || it.type === 'arrow') {
      const A = R([it.x + it.x1 * s, it.y + it.y1 * s]), B = R([it.x + it.x2 * s, it.y + it.y2 * s]);
      return { x: A[0], y: A[1], x1: 0, y1: 0, x2: (B[0] - A[0]) / s, y2: (B[1] - A[1]) / s };
    }
    if (it.type === 'rect') { // прямоугольник после поворота — многоугольник с теми же свойствами (его можно выровнять обратно)
      const P = [[0, 0], [it.w, 0], [it.w, it.h], [0, it.h]].map(([px, py]) => R([it.x + px * s, it.y + py * s])); const [x0, y0] = rebase(P);
      return { type: 'poly', closed: true, fk: 'rect', x: x0, y: y0, s: 1, size: it.size * s, pts: P.map(([x, y]) => [x - x0, y - y0]), w: null, h: null };
    }
    if (it.type === 'fig' && SOLID_KINDS.has(it.kind)) { // тело: поворачиваем в плоскости экрана и переносим центр
      const base = prepared(it), v0 = viewOf(base);
      const r = reproject(base, { ...v0, roll: (v0.roll || 0) - deg }, base.m);
      const nt = { ...it, ...r }; const b0 = worldBox(it), b1 = worldBox(nt);
      const c0 = R([(b0[0] + b0[2]) / 2, (b0[1] + b0[3]) / 2]), c1 = [(b1[0] + b1[2]) / 2, (b1[1] + b1[3]) / 2];
      return { ...r, x: r.x + c0[0] - c1[0], y: r.y + c0[1] - c1[1] };
    }
    // остальное (эллипс, фигуры, текст, формулы, графики, картинки) — поворот вокруг своего центра + перенос центра
    const [rcx, rcy] = rotCenter(it); const cw = [it.x + rcx * s, it.y + rcy * s], cn = R(cw);
    let rot = ((it.rot || 0) + deg) % 360; if (rot > 180) rot -= 360; if (rot < -180) rot += 360;
    return { x: it.x + cn[0] - cw[0], y: it.y + cn[1] - cw[1], rot: Math.abs(rot) < 1e-6 ? 0 : Math.round(rot * 1000) / 1000 };
  }
  function rotateGesture(pt, bb, k = 2) {
    const ids = [...S.sel].filter((id) => { const it = items.get(id); return it && !it.locked; });
    const C = [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2];
    const a0 = Math.atan2(pt[1] - C[1], pt[0] - C[0]);
    let th = 0;
    S.hidden = new Set(ids); cvOver.style.cursor = rotateCursor(k); invalidate();
    const snap = (t, ev) => { let d = t * 180 / Math.PI; if (ev?.shiftKey) d = Math.round(d / 15) * 15; else { const n = Math.round(d / 90) * 90; if (Math.abs(d - n) < 4) d = n; } return d * Math.PI / 180; };
    return {
      hideSel: true, rotC: C,
      rotAngle: () => th,
      drawScreen() {}, // пока крутим — панель над выделенным спрятана
      move(p, ev) { let t = Math.atan2(p[1] - C[1], p[0] - C[0]) - a0; while (t > Math.PI) t -= 2 * Math.PI; while (t < -Math.PI) t += 2 * Math.PI; th = snap(t, ev); invalidate(false); },
      drawOver(c) {
        c.save(); c.translate(C[0], C[1]); c.rotate(th); c.translate(-C[0], -C[1]);
        for (const id of ids) { const it = items.get(id); if (it) drawItem(c, it, null, S.view.z); }
        c.restore();
      },
      pvTmp: () => ids.map((id) => items.get(id)).filter(Boolean).map((it) => ({ ...it, ...rotateFields(it, th, C) })),
      end() {
        S.hidden = new Set(); updateCursor();
        if (Math.abs(th) > 1e-4) act(() => { for (const id of ids) { const it = items.get(id); if (!it) continue; const f = rotateFields(it, th, C);
          if (f.type && f.type !== it.type) { const { _lb, _segs, _sv, _pts, _path, _rc, ...plain } = it; yItems.delete(id); addItem({ ...plain, ...f, id, w: undefined, h: undefined }); } else setFields(id, f); } });
        invalidate();
      },
      cancel() { S.hidden = new Set(); invalidate(); },
    };
  }
  function handles(bb) {
    const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]); const P = selPad();
    const its = [...S.sel].map((id) => items.get(id)).filter(Boolean);
    const isLine = its.length === 1 && (its[0].type === 'line' || its[0].type === 'arrow');
    const hs = isLine ? [null, null, null, null] : [[x0 - P, y0 - P], [x1 + P, y0 - P], [x1 + P, y1 + P], [x0 - P, y1 + P]];
    // повёрнутый эллипс по одной оси не растягиваем — только целиком за угол
    const stretchable = its.some((i) => !['text', 'tex'].includes(i.type)) && !its.some((i) => rotOf(i));
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const one = its.length === 1 ? its[0] : null;
    if (one && (one.type === 'line' || one.type === 'arrow')) {
      // у линии — две палочки по бокам: растянуть по длине (для пологой — слева/справа, для крутой — сверху/снизу)
      if (Math.abs(one.x2 - one.x1) >= Math.abs(one.y2 - one.y1)) hs.push(null, [x1 + P, my], null, [x0 - P, my]);
      else hs.push([mx, y0 - P], null, [mx, y1 + P], null);
    } else if (stretchable) hs.push([mx, y0 - P], [x1 + P, my], [mx, y1 + P], [x0 - P, my]);
    return hs;
  }
  // Какая ручка под курсором: квадратик в углу или сторона рамки по всей длине (кроме самых углов)
  function handleAt(bb, x, y) {
    const hs = handles(bb);
    const hi = hs.findIndex((h, i) => h && i < 4 && Math.abs(h[0] - x) < 8 && Math.abs(h[1] - y) < 8);
    if (hi >= 0) return hi;
    const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]); const P = selPad();
    const L = x0 - P, R = x1 + P, T = y0 - P, B = y1 + P, M = 9;
    const inX = x > L + M && x < R - M, inY = y > T + M && y < B - M;
    if (hs[4] && inX && Math.abs(y - T) < 6) return 4;
    if (hs[5] && inY && Math.abs(x - R) < 6) return 5;
    if (hs[6] && inX && Math.abs(y - B) < 6) return 6;
    if (hs[7] && inY && Math.abs(x - L) < 6) return 7;
    return -1;
  }
  const handleCursor = (hi) => resizeCursor([45, 135, 45, 135, 90, 0, 90, 0][hi] || 0);
  // «Запекаем» растяжение по осям в геометрию объекта (чтобы линии не становились толще с одной стороны)
  function bakeStretch(it, ov) {
    const kx = ov.kx, ky = ov.ky;
    const x = ov.ax + (it.x - ov.ax) * kx, y = ov.ay + (it.y - ov.ay) * ky;
    switch (it.type) {
      case 'text': case 'tex': return { x, y };
      case 'stroke': return { x, y, pts: encodePts(decodePts(it).map(([px, py, pr]) => [px * kx, py * ky, pr]), it.q || 10), ...(it.cuts ? { cuts: scaleCuts(it.cuts, kx, ky) } : {}) };
      case 'line': case 'arrow': return { x, y, x1: it.x1 * kx, y1: it.y1 * ky, x2: it.x2 * kx, y2: it.y2 * ky };
      case 'poly': return { x, y, pts: it.pts.map(([px, py]) => [px * kx, py * ky]) };
      default: return { x, y, w: it.w * kx, h: it.h * ky };
    }
  }
  function topHit(wx, wy, tolPx = 7, allowLocked = false) {
    const a = pageItems(); const tol = tolPx / S.view.z;
    for (let i = a.length - 1; i >= 0; i--) {
      const it = a[i];
      if (it.locked && !allowLocked) continue;
      if (it.type === 'shade' || hiddenByShade(it)) continue;
      if (hitItem(it, wx, wy, tol)) return it;
    }
    return null;
  }

  // ---------- ввод ----------
  let gesture = null, hover = null, penSeenAt = 0, drawEndAt = -1e9, drawEndKind = '';
  // Колесо (или правую кнопку мыши) нажали, не отпустив левую: браузер не присылает нового нажатия, только движение
  // с другим набором кнопок. Пока колесо зажато, двигаем доску, а начатое дело (перенос, рамка, линия) ждёт и потом продолжается.
  let chordPan = null;
  const touches = new Map();
  let pinch = null;
  function readPoint(e, kind) {
    const [wx, wy] = toWorld(e.clientX, e.clientY);
    let p = e.pressure;
    let real = kind === 'pen';
    if (kind === 'mouse' && p > 0 && p !== 0.5) real = true; // планшет без Windows Ink
    if (!real) p = 0.5;
    else { if (!(p > 0)) p = 0.01; p = Math.pow(p, prefs.gamma); }
    return [wx, wy, p, e.clientX, e.clientY];
  }
  function eraserRadius() { return sz('eraser') / 2; }
  const bigEraser = () => S.tool === 'eraser' && eraserRadius() * 2 > 116; // такой круг рисуем сами (курсор браузера не больше 128 точек)
  const eraseR = () => (eraserRadius() + 2) / S.view.z; // стирает по видимому краю курсора (у круга есть белая обводка)
  // Цвет у фигур свой: поменяли цвет только что нарисованной линии — ручка остаётся прежнего цвета
  const shapeCtx = () => GROUPS.shapes.tools.includes(S.tool) || !!S.justDrawn;
  function currentColor() { return S.tool === 'hl' ? prefs.hlColor : shapeCtx() ? (prefs.shapeColor || prefs.penColor) : prefs.penColor; }

  cvOver.addEventListener('pointerdown', onDown, { passive: false });
  cvOver.addEventListener('pointermove', onMove, { passive: false });
  cvOver.addEventListener('pointerup', onUp, { passive: false });
  cvOver.addEventListener('pointercancel', onUp, { passive: false }); // Windows иногда отменяет перо у края экрана — сохраняем штрих, а не теряем
  cvOver.addEventListener('lostpointercapture', (e) => {
    if (gesture?.pid !== e.pointerId) return;
    if (!e.buttons) onUp(e);
    else gesture.captureLost = true;
  });
  // Capture can be revoked while the pen is still down. Follow the pointer
  // outside the canvas until the real release, or finish it if the window blurs.
  for (const type of ['pointermove', 'pointerup', 'pointercancel']) window.addEventListener(type, (e) => {
    if (!gesture?.captureLost || gesture.pid !== e.pointerId || e.target === cvOver) return;
    if (type === 'pointermove' && e.buttons) onMove(e); else onUp(e);
  }, true);
  window.addEventListener('blur', () => { hideLaser(); hover = null; if (gesture?.captureLost) finishGesture(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { hideLaser(); hover = null; } });
  const dropHover = () => { if (S.hoverShape && !gesture) { S.hoverShape = null; S.hoverShapeKey = ''; invalidate(false); } if (hover && !gesture) { hover = null; lastPtr = null; invalidate(false); } };
  window.addEventListener('pointermove', (e) => { if (e.target !== cvOver) dropHover(); }, true);
  window.addEventListener('pointerdown', (e) => { if (e.target !== cvOver) dropHover(); }, true);
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget) dropHover(); });
  document.addEventListener('mouseleave', dropHover);
  cvOver.addEventListener('pointerleave', (e) => { if (e.pointerType === 'pen') lastPenHover = null; if (!gesture) { lastPtr = null; hover = null; if (laserPoint && e.pointerType === 'touch') return; if (laserPoint) hideLaser(); else { pendingCursor = null; hub.broadcast({ t: 'cur', id: me.id, hide: true }); } invalidate(false); } });
  cvOver.addEventListener('contextmenu', (e) => e.preventDefault());
  // средняя кнопка (колесо) — двигать доску, как в других досках; браузерную «автопрокрутку» не включаем
  for (const t of ['mousedown', 'auxclick']) cvOver.addEventListener(t, (e) => { if (e.button === 1) e.preventDefault(); });
  cvOver.addEventListener('dblclick', (e) => e.preventDefault());

  function onDown(e) {
    e.preventDefault();
    { const nav = e.button === 0 && !S.space && S.tool !== 'laser' && activeNav(); if (nav && nav.down(e)) { navGrab = nav; return; } } // внутри графика: тянем и масштабируем сам график
    if (radialEl) { closeRadial(); if (e.button !== 2) return; }
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    closePopovers();
    if (e.button !== 1 && !S.space && S.tool !== 'hand') dropJustDrawn(); // любое нажатие на доску, кроме прокрутки (колесо, пробел, рука), — новое действие
    const wasEditing = !!(S.editingId || editorOpen);
    if (wasEditing) closeEditors(true);
    // написали текст или формулу и щёлкнули по пустому месту — текст готов, дальше пишем ручкой
    if (wasEditing && e.button === 0 && ['text', 'tex', 'graph', 'note'].includes(S.tool)) {
      const [wx0, wy0] = toWorld(e.clientX, e.clientY); const hit = topHit(wx0, wy0);
      if (!hit || hit.type !== S.tool) { setTool('pen', { noToggle: true }); return; }
    }
    const kind = e.pointerType;
    if (kind === 'pen') penSeenAt = Date.now();
    if (kind === 'touch') {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const penMode = Date.now() - penSeenAt < 5 * 60 * 1000;
      if (touches.size >= 2) {
        if (gesture && gesture.touch) { gesture.cancel?.(); gesture = null; }
        hideLaser(); startPinch(); return;
      }
      if (penMode || S.tool === 'hand') { gesture = panGesture(e); gesture.touch = true; return; }
    } else if (gesture) {
      // Предыдущее касание не прислало «отпустили» (так бывает у планшетов с пером), а человек уже нажал снова:
      // тем же указателем или кнопкой прокрутки (правая, колесо). Заканчиваем прошлый штрих и сразу выполняем новое нажатие.
      const lostUp = gesture.pid === e.pointerId || e.button === 1 || e.button === 2 || (kind === 'pen' && (e.buttons & 2)) || (gesture.pointerKind && gesture.pointerKind !== kind);
      if (!lostUp || gesture.touch) return; // уже рисуем другим указателем
      finishGesture();
    }
    try { cvOver.setPointerCapture(e.pointerId); } catch {}
    hover = { sx: e.clientX, sy: e.clientY, kind };
    lastPtr = { sx: e.clientX, sy: e.clientY, p: 0.5, kind, ev: { shiftKey: e.shiftKey, altKey: e.altKey } };
    const pt = readPoint(e, kind);
    let g;
    const barrel = (kind === 'pen' && (e.button === 2 || (e.buttons & 2)));
    const eraserEnd = e.button === 5 || (e.buttons & 32);
    if (e.button === 1 || S.space || S.tool === 'hand' || barrel || (kind === 'mouse' && e.button === 2)) { hideLaser(); g = panGesture(e); }
    else if (eraserEnd) g = eraserGesture(pt);
    else if (e.button === 0 || kind !== 'mouse') {
      const h = kind === 'pen' ? lastPenHover : null; lastPenHover = null;
      const lateMs = h ? e.timeStamp - h.t : 0, lateD = h ? Math.hypot(e.clientX - h.x, e.clientY - h.y) : 0;
      if (h && INK_TOOLS.has(S.tool) && lateMs > 45 && lateMs < 400 && lateD > 4 && lateD < 32) {
        const [hx, hy] = toWorld(h.x, h.y);
        g = inkGesture([hx, hy, pt[2], h.x, h.y], e);
        g.move(pt, e);
        STATS.lateStart = (STATS.lateStart || 0) + 1;
      } else { g = toolGesture(pt, e); }
    }
    if (!g) return;
    if (spring && !g.pan) spring.used = true;
    g.pid = e.pointerId; g.touch = kind === 'touch'; g.pointerKind = kind;
    gesture = g;
    invalidate(false);
  }
  // Запись сырых сигналов пера (Настройки → «Записать перо»), чтобы разобрать проблему по точным данным
  let penRec = null;
  function recEv(type, e) {
    if (!penRec) return;
    const base = { t: +e.timeStamp.toFixed(2), type, pt: e.pointerType, id: e.pointerId, b: e.buttons, btn: e.button };
    const one = (ev) => ({ ...base, t: +ev.timeStamp.toFixed(2), x: +ev.clientX.toFixed(2), y: +ev.clientY.toFixed(2), p: +ev.pressure.toFixed(4), tx: ev.tiltX, ty: ev.tiltY });
    if (type === 'move' && e.getCoalescedEvents) { const cs = e.getCoalescedEvents(); for (const c of (cs.length ? cs : [e])) penRec.ev.push(one(c)); }
    else penRec.ev.push(one(e));
    if (penRec.ev.length > 60000) stopPenRec();
  }
  function startPenRec(btn) {
    penRec = { started: new Date().toISOString(), ua: navigator.userAgent, dpr: devicePixelRatio, zoom: S.view.z, tool: S.tool, prefs: { steady: prefs.steady, gamma: prefs.gamma, thin: prefs.thin }, ev: [], btn,
      frames: [], long: [], items: items.size, ink: false, screen: [W, H] };
    // долгие задачи браузера (если поддерживается) — видно, что именно тормозит
    try { penRec.po = new PerformanceObserver((l) => { for (const e of l.getEntries()) penRec?.long.push([+e.startTime.toFixed(1), +e.duration.toFixed(1)]); }); penRec.po.observe({ type: 'longtask', buffered: false }); } catch {}
    penRec.timer = setTimeout(stopPenRec, 20000);
    penRec.badge = el('button', { class: 'rec-badge', onclick: stopPenRec }, el('span', { class: 'rec-dot' }), 'Запись пера · остановить');
    document.body.append(penRec.badge);
    for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave', 'pointerenter']) cvOver.addEventListener(t, recOther);
  }
  const recOther = (e) => recEv(e.type.replace('pointer', ''), e);
  function stopPenRec() {
    if (!penRec) return;
    clearTimeout(penRec.timer);
    for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave', 'pointerenter']) cvOver.removeEventListener(t, recOther);
    penRec.badge?.remove();
    try { penRec.po?.disconnect(); } catch {}
    const { timer, btn, badge, po, ...data } = penRec; penRec = null;
    download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `запись-пера-${stamp()}.json`);
    if (btn && document.body.contains(btn)) btn.textContent = 'Записать перо';
  }
  // Последняя точка, где перо висело над экраном (без касания). Windows иногда задерживает начало касания
  // (перо уже пишет, а браузер узнаёт об этом позже и в другом месте) — тогда начинаем линию отсюда.
  let lastPenHover = null;
  function onMove(e) {
    if (gesture?.captureLost && gesture.pid === e.pointerId) {
      if (!e.buttons) { onUp(e); return; }
      if (e.target === cvOver) {
        try { cvOver.setPointerCapture(e.pointerId); gesture.captureLost = !cvOver.hasPointerCapture(e.pointerId); } catch {}
      }
    }
    if (penRec) recEv('move', e);
    if (navGrab && navGrab.move(e)) return;
    { const nav = S.tool !== 'laser' && activeNav(); if (nav) nav.hover(e); }
    if (e.pointerType === 'pen') penSeenAt = Date.now();
    if (e.pointerType === 'pen' && !e.buttons) lastPenHover = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    if (e.pointerType !== 'touch') {
      const pr = readPoint(e, e.pointerType)[2];
      lastPtr = { sx: e.clientX, sy: e.clientY, p: pr, kind: e.pointerType, ev: { shiftKey: e.shiftKey, altKey: e.altKey } };
      if (bigEraser()) invalidate(false);
    }
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch) { movePinch(); return; }
    }
    const kind = e.pointerType;
    if (gesture && gesture.pid === e.pointerId) {
      e.preventDefault();
      if (kind === 'mouse' && !gesture.pan) {
        const want = (e.buttons & 4) || (e.buttons & 2);
        if (want && !chordPan) chordPan = panGesture({ clientX: e.clientX, clientY: e.clientY, button: 1, buttons: 4, pointerType: 'mouse' });
        if (chordPan) {
          if (want) { chordPan.move(readPoint(e, kind)); hover = { sx: e.clientX, sy: e.clientY, kind }; invalidate(false); return; }
          chordPan.end(); chordPan = null; updateCursor();
        }
      }
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      const list = evs.length ? evs : [e];
      for (const ev of list) gesture.move(readPoint(ev, kind), ev);
      hover = { sx: e.clientX, sy: e.clientY, kind };
      invalidate(false);
    } else if (!gesture) {
      if (S.space && kind !== 'touch' && !e.buttons && hover && hover.kind === kind) {
        S.view.x += e.clientX - hover.sx; S.view.y += e.clientY - hover.sy; viewChanged();
      }
      hover = { sx: e.clientX, sy: e.clientY, kind };
      if (poly) { const [wx, wy] = toWorld(e.clientX, e.clientY); poly.cur = [wx, wy]; }
      if (poly) invalidate(false);
      if (S.tool === 'select') hoverCursor(e.clientX, e.clientY);
    }
    if (S.tool === 'laser' && !gesture && !S.space && !pinch) {
      if (laserPress?.id === e.pointerId && (e.buttons & 1)) extendTrail(e);
      else { if (laserPress?.id === e.pointerId) laserPress = null; showLaser(e.clientX, e.clientY); }
    }
  }
  function onUp(e) {
    if (laserPress?.id === e.pointerId) {
      if (e.type === 'pointerup') { extendTrail(e, true); flushPointer(); }
      laserPress = null;
      if (e.type === 'pointercancel') hideLaser();
    }
    if (laserPoint && e.pointerType === 'touch') {
      if (e.type === 'pointercancel') hideLaser();
      else touchLaserTimeout = setTimeout(hideLaser, 1800);
    }
    if (navGrab && navGrab.up(e)) { if (!navGrab.busy()) navGrab = null; return; }
    if (e.pointerType === 'touch') { touches.delete(e.pointerId); if (pinch && touches.size < 2) { pinch = null; viewChanged(); } }
    if (chordPan) { chordPan.end(); chordPan = null; }
    if (gesture && gesture.pid === e.pointerId) finishGesture(e);
  }
  function finishGesture(e = null) {
    const g = gesture; gesture = null; drawEndAt = performance.now(); drawEndKind = g.pointerKind;
    try { cvOver.releasePointerCapture(g.pid); } catch {}
    if (e && g.finalPoint && e.type === 'pointerup' && Number.isFinite(e.clientX)) { const q = toWorld(e.clientX, e.clientY); g.finalPoint([q[0], q[1], 0.5]); }
    g.end(e || {});
    invalidate(!g.cheapEnd);
  }
  function startPinch() {
    const [a, b] = [...touches.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: { ...S.view } };
  }
  function movePinch() {
    const [a, b] = [...touches.values()]; if (!b) return;
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const v0 = pinch.view; const z = clamp(v0.z * (d / pinch.d), Math.min(ZMIN, v0.z), ZMAX);
    const wx = (pinch.mx - v0.x) / v0.z, wy = (pinch.my - v0.y) / v0.z;
    S.view = { z, x: mx - wx * z, y: my - wy * z };
    if (S.follow) { S.follow = null; renderStatus(); }
    invalidate(); renderZoom();
  }

  // колесо: Ctrl/щипок трекпада — масштаб; колесо мыши — масштаб (или прокрутка, см. настройки)
  cvOver.addEventListener('wheel', (e) => {
    e.preventDefault();
    { const nav = activeNav(); if (nav && nav.wheel(e)) return; }
    // Перо на Windows: быстрый штрих система принимает за «взмах» и присылает прокрутку, и доска уезжает.
    // Прокрутку во время письма и сразу после него не принимаем (масштаб с Ctrl работает всегда).
    // Это касается только пера и пальца: у мыши «взмахов» не бывает. Перенесли рисунок мышью — колесо крутит доску сразу,
    // а если кнопка ещё зажата, доска едет, и выделенное едет вместе с курсором.
    const mouseG = gesture && gesture.pointerKind === 'mouse' && !gesture.pan && !INK_TOOLS.has(S.tool);
    if (!e.ctrlKey && !e.metaKey && ((gesture && !mouseG) || (drawEndKind !== 'mouse' && performance.now() - drawEndAt < 700))) return;
    // Колесо: вверх/вниз. Shift+колесо: влево/вправо. Ctrl+колесо или щипок на тачпаде: масштаб.
    // Тачпад двумя пальцами: свободно в любую сторону (берём обе оси сразу).
    const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? H : 1;
    let dx = e.deltaX * k, dy = e.deltaY * k;
    const looksLikeMouse = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Math.abs(e.deltaY - Math.round(e.deltaY)) < 0.01); // при масштабе экрана колесо даёт почти целые шаги
    if (e.ctrlKey || e.metaKey || (prefs.wheel === 'zoom' && looksLikeMouse && !e.shiftKey)) {
      const pinch = e.ctrlKey && !looksLikeMouse;
      if (pinch) zoomAt(e.clientX, e.clientY, Math.exp(-clamp(dy, -120, 120) * 0.01));
      else if (dy) zoomStep(dy < 0 ? 1 : -1, e.clientX, e.clientY); // щелчок колеса — шаг 5%
      return;
    }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    S.view.x -= dx; S.view.y -= dy;
    viewChanged();
    if (mouseG && lastPtr) { const [wx, wy] = toWorld(lastPtr.sx, lastPtr.sy); gesture.move([wx, wy, lastPtr.p, lastPtr.sx, lastPtr.sy], lastPtr.ev); invalidate(false); }
  }, { passive: false });

  // курсор подсказывает, что будет: растянуть, сдвинуть
  let hoverRaf = 0, hoverXY = null;
  function hoverCursor(sx, sy) {
    hoverXY = [sx, sy];
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0; if (gesture || S.tool !== 'select' || S.space) return;
      const [x, y] = hoverXY; let c = 'default';
      { const nav = activeNav(); if (nav && nav.inside(x, y)) { cvOver.style.cursor = 'grab'; return; } } // внутри графика — рука: можно тянуть
      const sm = shapeSel();
      const hs = sm ? shapeHit(sm, x, y) : null, hk = hs ? JSON.stringify(hs) : '';
      if (hk !== (S.hoverShapeKey || '')) { S.hoverShape = hs; S.hoverShapeKey = hk; invalidate(false); }
      if (hs) { cvOver.style.cursor = hs.mode === 'vertex' ? 'none' : moveCursor(); return; }
      const es = !sm && editSel(); const sh = es && editHit(es, x, y);
      const hv = sh && sh.mode === 'vertex' ? { id: es.it.id, i: sh.i } : null;
      if ((hv && hv.i) !== (S.hoverVert && S.hoverVert.i) || (hv && hv.id) !== (S.hoverVert && S.hoverVert.id)) { S.hoverVert = hv; invalidate(false); }
      if (sh) { cvOver.style.cursor = sh.mode === 'vertex' ? 'none' : sh.mode === 'roll' ? rotateCursor(sh.k) : 'grab'; return; }
      if (S.sel.size) {
        const bb = selectionBox();
        if (bb) {
          const hi = sm ? -1 : handleAt(bb, x, y);
          const rk = hi < 0 && !sm ? rotCornerAt(bb, x, y) : -1;
          if (rk >= 0) { cvOver.style.cursor = rotateCursor(rk); return; }
          if (hi >= 0) c = handleCursor(hi);
          else { const [wx, wy] = toWorld(x, y); if (wx >= bb[0] && wx <= bb[2] && wy >= bb[1] && wy <= bb[3]) c = moveCursor(); }
        }
      }
      if (c === 'default') { const [wx, wy] = toWorld(x, y); c = topHit(wx, wy) ? moveCursor() : selectCursor(); }
      cvOver.style.cursor = c;
    });
  }

  let lastPtr = null;

  // ---------- жесты ----------
  function panGesture(e) {
    const sx = e.clientX, sy = e.clientY, v0 = { ...S.view }; let moved = false;
    const rightClick = e.button === 2 || (e.pointerType === 'pen' && (e.buttons & 2));
    cvOver.style.cursor = 'grabbing';
    return {
      pan: true, hideSel: false,
      move(pt) { if (Math.hypot(pt[3] - sx, pt[4] - sy) > 4) moved = true; if (!moved) return; S.view.x = v0.x + (pt[3] - sx); S.view.y = v0.y + (pt[4] - sy); viewChanged(); },
      end() {
        cvOver.style.cursor = ''; updateCursor();
        if (!rightClick || moved) return;
        const [wx, wy] = toWorld(sx, sy); const hit = topHit(wx, wy, 7, true);
        if (hit || e.pointerType !== 'pen') canvasMenu(sx, sy); else radialMenu(sx, sy);
      },
    };
  }

  // A palette click may recolour only the object from the last bucket tap.
  // Refreshes from undo, another participant or a page switch invalidate it.
  let lastFill = null, faceShading = false, clearingFill = false;
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest?.('.cbtn,.cur-color,.pal-pop,[data-grp="size:bucket"]')) lastFill = null;
  }, true);
  function freshFill() {
    return S.tool === 'bucket' && lastFill && lastFill.page === S.page &&
      items.get(lastFill.id) === lastFill && !lastFill.locked && !hiddenByShade(lastFill) ? lastFill : null;
  }
  function paintFill(it, color) {
    const fields = it.type === 'region' ? {color} : {fill:true, fillColor:color, fo:1};
    if (it.type === 'fig' && SOLID_KINDS.has(it.kind)) fields.faceShading = faceShading;
    act(() => setFields(it.id, fields));
    lastFill = items.get(it.id);
  }
  function clearFill(it) {
    if (!it || it.locked || hiddenByShade(it)) return;
    if (it.type === 'region') yItems.delete(it.id);
    else if (isFilled(it)) setFields(it.id, { fill:false, fillColor:null, fo:FILL_ALPHA, faceShading:false });
  }
  function fillAt(x,y) {
    const all = pageItems().filter(it => !hiddenByShade(it));
    const color = currentColor();
    let target = null;
    for (let i=all.length-1;i>=0;i--) {
      const it = all[i];
      // Transparent outlines may sit above a separately filled compartment.
      if (clearingFill && fillableItem(it) && !it.fill) continue;
      if (fillableItem(it) && hitItem({...it,fill:true},x,y,0)) { target=it; break; }
      if (['image','region','shade'].includes(it.type) && hitItem(it,x,y,0)) {
        if (it.type === 'region') { target=it; break; }
        if (it.type !== 'shade' || !it.open) return;
      }
    }
    if (target?.locked) { toast('Объект закреплён'); return; }
    if (clearingFill) {
      if (target) act(() => clearFill(target));
      else toast('Здесь нет заливки');
      return;
    }
    if (target) {
      const [l,t,r,b] = worldBox(target);
      // A dividing line or a smaller closed contour makes two separate areas.
      const divided = all.some(other => {
        if (other===target || !(other.type==='stroke' || ERASABLE_SHAPES.has(other.type))) return false;
        const [a,c,d,f] = worldBox(other);
        return a<r && c<b && d>l && f>t && !(a<=l && c<=t && d>=r && f>=b && fillableItem(other));
      });
      if (target.type==='region' || (target.type==='fig' && SOLID_KINDS.has(target.kind)) ||
          (!divided && !target.cuts?.length)) return paintFill(target,color);
    }
    // A patch inside a divided, unfilled shape sits underneath its outline.
    // A second bucket tap should reuse the patch without covering that line.
    if (target && !target.fill) {
      for (let i=all.length-1;i>=0;i--) {
        const patch=all[i];
        if (patch.type==='region' && !patch.locked && hitItem(patch,x,y,0)) return paintFill(patch,color);
      }
    }
    const region = findRegion(all,x,y);
    if (!region) { toast('Нажмите внутри замкнутого контура'); return; }
    const id = uid();
    // A separate patch sits behind the ink. Never cover an imported image.
    const z = target?.fill ? target.z + 0.001 : (all[0]?.z ?? 0) - 1;
    act(() => addItem({...region, id, page:S.page, color, z}));
    lastFill = items.get(id);
  }
  function bucketOptions(anchor) {
    const modes = el('div', {class:'sz-modes bucket-modes'});
    const choose = clear => {
      if (clear) lastFill = null;
      clearingFill = clear;
      if (S.tool !== 'bucket') setTool('bucket');
      else renderToolbar();
      refresh();
    };
    for (const [clear,label] of [[false,'Залить'],[true,'Убрать заливку']]) {
      modes.append(el('button',{class:'sz-mode',onclick:()=>choose(clear)},
        icon(clear?'bucketOff':'bucket'),label));
    }
    const refresh = () => {
      for (const [i,b] of [...modes.children].entries()) {
        b.classList.toggle('on', !!i === clearingFill);
        b.setAttribute('aria-pressed',String(!!i === clearingFill));
      }
    };
    refresh();
    const button = el('button', {class:'mi bucket-shadow', role:'checkbox', 'aria-checked':String(faceShading),
      onclick:() => {
        faceShading = !faceShading;
        button.setAttribute('aria-checked', String(faceShading));
        if (S.tool !== 'bucket' || clearingFill) choose(false);
        const it = freshFill();
        if (it?.type === 'fig' && SOLID_KINDS.has(it.kind)) paintFill(it,it.fillColor);
      }}, el('span',{class:'mi-l'},el('span',{class:'ic',html:figIcon('cube')}),'Тени на гранях'),
      el('span',{class:'bucket-check','aria-hidden':'true',html:ICONS.check}));
    const pop = popover(anchor,[modes,el('div',{class:'mh'},'Стереометрия'),button]);
    hoverPop(pop,anchor,'size:bucket');
  }

  function toolGesture(pt, e) {
    switch (S.tool) {
      case 'laser':
        showLaser(e.clientX, e.clientY);
        if (e.button === 0) { laserPress = { id: e.pointerId, last: null }; extendTrail(e); }
        return null;
      case 'pen': case 'hl': case 'dpen': return inkGesture(pt, e);
      case 'eraser': return eraserGesture(pt);
      case 'bucket': {
        const page=S.page;
        return {move(){}, end(up) {
          if (up.type==='pointerup' && S.page===page && S.tool==='bucket' &&
              Math.hypot(up.clientX-e.clientX,up.clientY-e.clientY)<12) fillAt(pt[0],pt[1]);
        }};
      }
      case 'select': return selectGesture(pt, e);
      case 'line': case 'dline': case 'arrow': case 'darrow': case 'arrow2': case 'arrowin': case 'rect': case 'ellipse': case 'circle': return shapeGesture(pt);
      default: if (S.tool.startsWith('fig:')) return shapeGesture(pt);
      case 'poly': polyClick(pt); return null;
      case 'text': {
        const hit = topHit(pt[0], pt[1]);
        if (hit && hit.type === 'text') openTextEditor(hit); else openTextEditor(null, pt[0], pt[1] - sz('text') * 0.6);
        return null;
      }
      case 'tex': { const hit = topHit(pt[0], pt[1]); openTexEditor(hit && hit.type === 'tex' ? hit : null, pt[0], pt[1]); return null; }
      case 'graph': { const hit = topHit(pt[0], pt[1]); openGraphEditor(hit && hit.type === 'graph' ? hit : null, pt[0], pt[1]); return null; }
      case 'note': {
        const hit = topHit(pt[0], pt[1]);
        if (hit && hit.type === 'note') { openTextEditor(hit); return null; }
        const id = uid();
        act(() => addItem({ id, type: 'note', page: S.page, z: zTop(S.page), x: pt[0] - 110, y: pt[1] - 30, s: 1, w: 220, h: 200, bg: '#fff3bf', text: '', fs: 20, color: '#212529' }));
        openTextEditor(items.get(id));
        return null;
      }
      case 'image': pickFile(pt); return null;
    }
    return null;
  }

  // перо и маркер
  // Склейка разрыва: перо на миг теряет касание при очень лёгком нажиме. Признак — почти мгновенное
  // повторное касание почти в той же точке. Быстрые пунктиры сюда не попадают: у них и пауза, и шаг больше.
  let lastInk = null;
  const REJOIN_MS = 35, REJOIN_PX = 4;
  function inkGesture(pt, e) {
    hub.record('pen-down',null,{ink:hub.inkSeq+1});
    const kind = S.tool === 'hl' ? 'hl' : S.tool === 'dpen' ? 'dash' : 'pen';
    const real = e.pointerType === 'pen' || (e.pointerType === 'mouse' && e.pressure > 0 && e.pressure !== 0.5);
    const now0 = e.timeStamp || performance.now();
    const color = currentColor(), size = kind === 'dash' ? sz('pen') * 0.9 : sz(kind);
    const L = lastInk;
    const rejoin = L && now0 - L.t < REJOIN_MS && L.kind === kind && L.color === color && L.size === size && items.has(L.id) &&
      Math.hypot(pt[0] - L.end[0], pt[1] - L.end[1]) * S.view.z < REJOIN_PX;
    const sb = new StrokeBuilder({
      x: pt[0], y: pt[1], p: pt[2], t: now0, device: e.pointerType === 'pen' ? 'pen' : 'mouse',
      steady: prefs.steady, zoom: () => S.view.z, continueKeys: rejoin ? L.keys : null,
    });
    // толщина линии всегда одна и та же, нажим пера её не меняет (как маркер на доске)
    const g = { sid: uid(), page: S.page, sent: 0, rev: 0, kind, v: 2, color, size, thin: 0, prevId: rejoin ? L.id : null, cheapEnd: true };
    if (g.prevId) { S.hidden.add(g.prevId); STATS.rejoin = (STATS.rejoin || 0) + 1; }
    g.syncInk = (link, from = 0) => {
      const points = sb.straightLine ? sb.straightKeys : sb.keys;
      for (let i = from; i < points.length; i += 128) {
        const packet = inkPacket(g, i, 'inkSync');
        packPoints(packet.pts, points, i, Math.min(i + 128, points.length));
        link.sendJSON(packet);
      }
    };
    liveSend(g, sb.keys);
    flushInk();
    g.move = (p, ev) => {
      if (ev && ev.shiftKey) { stopHold(); sb.straight(p[0], p[1]); replaceInk(g, sb.straightKeys); return; }
      if (sb.straightLine) { sb.unstraight(); replaceInk(g, sb.keys); }
      const f = sb.add(p[0], p[1], p[2], (ev && ev.timeStamp) || performance.now());
      if (!sb.isDot) stopHold();
      if (f) liveSend(g, [f]);
    };
    g.drawOver = (c) => {
      c.fillStyle = g.color; c.globalAlpha = kind === 'hl' ? MARKER_ALPHA : 1;
      // пунктир: те же координаты, что попадут в сохранённую линию (шаг 0,1) — штрихи не сдвигаются при отпускании
      const lv = sb.live(kind !== 'dash');
      paintInk(c, g, kind === 'dash' ? lv.map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10, q[2]]) : lv, true);
      c.globalAlpha = 1;
    };
    g.finalPoint = (p) => { if (kind !== 'dash') sb.end(p[0], p[1]); };
    g.dbg = () => { const geo = sb.geometry(); return { body: geo[geo.length - 1], tip: sb.tip, raw: sb.raw, inSlop: sb.isDot }; };
    const stopHold = () => {}; // удержание пера больше не включает выделение — можно спокойно думать, не убирая ручку
    g.end = () => {
      stopHold();
      flushInk(); // отправить конец линии до обработки и записи в Yjs
      const pts = kind === 'dash' && !sb.isDot && !sb.straightLine ? sb.live(false).map((q) => q.slice(0, 3)) : sb.final(); // пунктир — как на экране, без пересглаживания
      let x0 = Infinity, y0 = Infinity;
      for (const q of pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); }
      const q = S.view.z >= 2 ? 100 : 10; // при сильном увеличении храним точнее — маленькие буквы и кружки без «граней»
      x0 = Math.floor(x0 * q) / q; y0 = Math.floor(y0 * q) / q; // начало на сетке хранения — точки не сдвигаются при сохранении
      const local = pts.map((q) => [q[0] - x0, q[1] - y0, q[2]]);
      const id = g.sid; const prev = g.prevId ? items.get(g.prevId) : null;
      act(() => {
        if (prev) yItems.delete(prev.id);
        addItem({ id, type: 'stroke', page: g.page, z: prev ? prev.z : zTop(g.page), x: x0, y: y0, s: 1, color: g.color, size: g.size, kind, v: 2, thin: g.thin, ...(q === 100 ? { q } : {}), pts: encodePts(local, q) });
      });
      if (g.prevId) S.hidden.delete(g.prevId);
      lastInk = { id, t: performance.now(), kind, color: g.color, size: g.size, keys: sb.keys, end: sb.isDot ? [sb.start[0], sb.start[1]] : [sb.raw[0], sb.raw[1]] };
      liveEnd(g, true);
    };
    g.cancel = () => { stopHold(); if (g.prevId) S.hidden.delete(g.prevId); liveEnd(g); };
    return g;
  }

  // ластик: целиком (по умолчанию) или точный (разрезает штрихи)
  // Ластик: целиком (по умолчанию) или точный — режет и линии, и фигуры ровно по своему кругу.
  // Точный: часть линии исчезает, если её чернила заходят в круг; края обрезаются точно по окружности.
  // длина пути от начала до каждой точки (4-я координата) — чтобы куски пунктира сохраняли свой рисунок
  function withArc(pts, s0 = 0) {
    let L = s0; return pts.map((q, i) => { if (i) L += Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]); return [q[0], q[1], q[2] ?? 1, L]; });
  }
  function clipOut(pts, cx, cy, R, hw, merge = true) {
    // R — радиус ластика, hw(p) — полуширина линии при нажиме p (край чернил, а не середина)
    const runs = []; let run = []; let changed = false;
    const rad = (p) => R + hw(p ?? 1);
    if (pts.length === 1) { const q = pts[0]; return Math.hypot(q[0] - cx, q[1] - cy) < rad(q[2]) ? { runs: [], changed: true } : { runs: [pts], changed: false }; }
    const a0 = pts[0];
    if (Math.hypot(a0[0] - cx, a0[1] - cy) < rad(a0[2])) changed = true; else run.push(a0);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - cx, fy = a[1] - cy;
      const Rr = rad(((a[2] ?? 1) + (b[2] ?? 1)) / 2);
      const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - Rr * Rr;
      let s0 = 1, s1 = 0;
      if (A > 1e-12) { const disc = B * B - 4 * A * C; if (disc > 0) { const sq = Math.sqrt(disc); s0 = Math.max(0, (-B - sq) / (2 * A)); s1 = Math.min(1, (-B + sq) / (2 * A)); } }
      else if (C < 0) { s0 = 0; s1 = 1; }
      const lerp = (t) => a.map((v, k) => v + ((b[k] ?? v) - v) * t);
      if (s0 < s1) {
        changed = true;
        if (s0 > 0) run.push(lerp(s0));
        if (run.length) runs.push(run);
        run = s1 < 1 ? [lerp(s1), b] : [];
      } else run.push(b);
    }
    if (run.length) runs.push(run);
    // замкнутый контур (прямоугольник, эллипс): кусок через «шов» в начале — одна линия, а не две
    const z = pts[pts.length - 1];
    if (merge && changed && runs.length >= 2 && Math.hypot(a0[0] - z[0], a0[1] - z[1]) < 1e-9 && runs[0][0] === a0 && runs[runs.length - 1][runs[runs.length - 1].length - 1] === z) {
      const lastRun = runs.pop(); runs[0] = [...lastRun, ...runs[0].slice(1)];
    }
    const len = (r) => { let L = 0; for (let i = 1; i < r.length; i++) L += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]); return L; };
    return { runs: changed ? runs.filter((r) => r.length >= 2 && len(r) > 0.05) : runs, changed };
  }
  // Одно касание ластика в точке (wx, wy) радиуса r. st — куда складывать результат: {hidden, pieces}.
  // Тем же кодом у собеседника повторяется стирание по ходу (по присланным точкам).
  function eraseApply(st, wx, wy, r, precise) {
    for (const it of pageItems()) {
      if (it.locked || st.hidden.has(it.id) || hiddenByShade(it)) continue;
      if (it.type === 'image') { continue; }
      const isStroke = it.type === 'stroke', isShape = ERASABLE_SHAPES.has(it.type);
      if (precise && (isStroke || isShape)) {
        const s = it.s || 1; const lx = (wx - it.x) / s, ly = (wy - it.y) / s, lr = r / s;
        const lb = localBox(it);
        if (lx < lb[0] - lr || ly < lb[1] - lr || lx > lb[2] + lr || ly > lb[3] + lr) continue;
        let next = []; let changed = false;
        if (isStroke) {
          // полуширина пера при нажиме p (как в perfect-freehand), у пунктира и маркера — постоянная
          const thin = it.kind === 'pen' ? (it.thin ?? 0.5) : 0;
          const hw = (p) => it.size * Math.max(0.05, 0.5 - thin * (0.5 - p));
          const dash = it.kind === 'dash';
          for (const piece of st.pieces.get(it.id) || [dash ? withArc(decodePts(it), it.doff || 0) : decodePts(it)]) { const c = clipOut(piece, lx, ly, lr, hw, !dash); if (c.changed) changed = true; next.push(...c.runs); }
          if (changed) {
            const one = decodePts(it).length === 1;
            const kept = next.filter((r2) => r2.length >= 2 || one);
            if (!kept.length) { st.hidden.add(it.id); st.pieces.delete(it.id); } else st.pieces.set(it.id, kept);
          }
        } else {
          let cur = st.pieces.get(it.id);
          if (!cur) { const sp = shapePolys(it); cur = [...sp.polys.map((pc) => ({ ...pc, pts: withArc(pc.pts, it.type === 'poly' ? it.doff || 0 : 0) })), ...sp.texts.map((t) => ({ text: true, ...t }))]; }
          for (const pc of cur) {
            if (pc.text) { next.push(pc); continue; }
            const c = clipOut(pc.pts, lx, ly, lr, () => pc.w / 2, !pc.dash);
            if (c.changed) changed = true;
            for (const rn of c.runs) next.push({ pts: rn, dash: pc.dash, w: pc.w });
          }
          if (changed) {
            if (!next.some((pc) => !pc.text)) { st.hidden.add(it.id); st.pieces.delete(it.id); } else st.pieces.set(it.id, next);
          }
        }
      } else if (isStroke || isShape) {
        // целиком: линия или фигура исчезает, только если её чернила реально заходят в круг ластика
        const s = it.s || 1; const lx = (wx - it.x) / s, ly = (wy - it.y) / s, lr = r / s;
        const lb = localBox(it);
        if (lx < lb[0] - lr || ly < lb[1] - lr || lx > lb[2] + lr || ly > lb[3] + lr) continue;
        let hit = false;
        if (isStroke) {
          const thin = it.kind === 'pen' ? (it.thin ?? 0.5) : 0;
          hit = clipOut(decodePts(it), lx, ly, lr, (p) => it.size * Math.max(0.05, 0.5 - thin * (0.5 - p))).changed;
        } else {
          const filled = isFilled(it);
          hit = (filled && hitItem(it, wx, wy, 0)) || shapePolys(it).polys.some((pc) => clipOut(pc.pts, lx, ly, lr, () => pc.w / 2).changed);
        }
        if (hit) st.hidden.add(it.id);
      } else if (hitItem(it, wx, wy, r)) st.hidden.add(it.id);
    }
  
  }
  // Ластик «целиком»: проверяем всю полосу, которую круг прошёл между двумя точками, а не отдельные касания.
  // Расстояние от середины линии до пути центра ластика сравниваем с радиусом ластика плюс половиной толщины линии:
  // линия исчезает ровно в тот миг, когда край её чернил касается края круга, при любой скорости.
  function segDist2(ax, ay, bx, by, cx, cy, dx, dy) { // квадрат расстояния между отрезками AB и CD
    const o = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
    const d1 = o(cx, cy, dx, dy, ax, ay), d2 = o(cx, cy, dx, dy, bx, by), d3 = o(ax, ay, bx, by, cx, cy), d4 = o(ax, ay, bx, by, dx, dy);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
    const ps = (px, py, ux, uy, vx, vy) => { const wx = vx - ux, wy = vy - uy, L = wx * wx + wy * wy; let t = L > 1e-12 ? ((px - ux) * wx + (py - uy) * wy) / L : 0; t = t < 0 ? 0 : t > 1 ? 1 : t; const ex = ux + wx * t - px, ey = uy + wy * t - py; return ex * ex + ey * ey; };
    return Math.min(ps(ax, ay, cx, cy, dx, dy), ps(bx, by, cx, cy, dx, dy), ps(cx, cy, ax, ay, bx, by), ps(dx, dy, ax, ay, bx, by));
  }
  function makeWholeEraser(raw = false) {
    const cache = new Map();
    const geom = (it) => {
      let g = cache.get(it.id); if (g) return g;
      if (it.type === 'stroke') {
        const thin = it.kind === 'pen' ? (it.thin ?? 0.5) : 0;
        const hw = (p) => it.size * Math.max(0.05, 0.5 - thin * (0.5 - (p ?? 1)));
        g = { polys: [{ pts: decodePts(it), hw, max: it.size / 2 }] };
      } else if (ERASABLE_SHAPES.has(it.type)) {
        g = { polys: shapePolys(it).polys.map((pc) => ({ pts: pc.pts, hw: () => pc.w / 2, max: pc.w / 2 })), fill: isFilled(it) };
      } else g = { other: true };
      g.box = localBox(it); g.max = g.polys ? Math.max(0, ...g.polys.map((pc) => pc.max)) : 0;
      cache.set(it.id, g); return g;
    };
    const hitPoly = (pts, ax, ay, bx, by, lr, hw) => {
      if (!pts.length) return false;
      if (pts.length === 1) { const R = lr + hw(pts[0][2]); return segDist2(pts[0][0], pts[0][1], pts[0][0], pts[0][1], ax, ay, bx, by) <= R * R; }
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i], R = lr + hw(((p[2] ?? 1) + (q[2] ?? 1)) / 2);
        if (segDist2(p[0], p[1], q[0], q[1], ax, ay, bx, by) <= R * R) return true;
      }
      return false;
    };
    // a, b — точки центра ластика на доске; r — радиус; into — куда сложить задетые
    return (a, b, r, into, skip) => {
      for (const it of pageItems()) {
        if (it.locked || into.has(it.id) || (skip && skip.has(it.id)) || it.type === 'image' || hiddenByShade(it)) continue;
        const g = geom(it);
        if (g.other && !raw && it.cuts && it.cuts.length) { // текст или формула с вырезом: касание только оставшейся части
          const [qa0, qa1] = toItemLocal(it, a[0], a[1]), [qb0, qb1] = toItemLocal(it, b[0], b[1]), lr = r / (it.s || 1), R2 = lr * lr;
          if (inkSamples(it).some((q) => segDist2(q[0], q[1], q[0], q[1], qa0, qa1, qb0, qb1) <= R2 && !inCuts(it.cuts, q[0], q[1]))) into.add(it.id);
          continue;
        }
        if (g.other) { // текст, формулы и прочее: касания по пути через каждые полрадиуса
          const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (r * 0.5)));
          for (let i = 0; i <= n; i++) if (hitItem(it, a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, r)) { into.add(it.id); break; }
          continue;
        }
        const s = it.s || 1, ax = (a[0] - it.x) / s, ay = (a[1] - it.y) / s, bx = (b[0] - it.x) / s, by = (b[1] - it.y) / s, lr = r / s, m = lr + g.max;
        const bb = g.box;
        if (Math.max(ax, bx) < bb[0] - m || Math.max(ay, by) < bb[1] - m || Math.min(ax, bx) > bb[2] + m || Math.min(ay, by) > bb[3] + m) continue;
        if (!(g.polys.some((pc) => hitPoly(pc.pts, ax, ay, bx, by, lr, pc.hw)) || (g.fill && (hitItem(it, a[0], a[1], 0) || hitItem(it, b[0], b[1], 0))))) continue;
        // у объекта есть стёртые места: считается касание только оставшихся чернил
        if (!raw && it.cuts && it.cuts.length) {
          const [qa0, qa1] = toItemLocal(it, a[0], a[1]), [qb0, qb1] = toItemLocal(it, b[0], b[1]), R2 = lr * lr;
          if (!inkSamples(it).some((q) => segDist2(q[0], q[1], q[0], q[1], qa0, qa1, qb0, qb1) <= R2 && !inCuts(it.cuts, q[0], q[1]))) continue;
        }
        into.add(it.id);
      }
    };
  }
  // ---------- точный ластик ----------
  // Стирает ровно то, что попало под круг: к линии или фигуре добавляется «вырез» — путь центра ластика с его радиусом
  // (в координатах самого объекта). Толстая линия, задетая краем, теряет только этот край.
  const contentBox = (it) => (rotOf(it) ? localBox({ ...it, rot: 0, _lb: undefined }) : localBox(it));
  function toItemLocal(it, wx, wy) {
    const s = it.s || 1; let x = (wx - (it.x || 0)) / s, y = (wy - (it.y || 0)) / s;
    if (rotOf(it)) [x, y] = rotPt(it, x, y, -1);
    return [x, y];
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  // вырезы для объекта по пути ластика (мировые точки): только куски пути рядом с объектом
  function cutsFor(it, trail, r) {
    const s = it.s || 1, lr = r / s, b = contentBox(it), m = lr + 1;
    const L = trail.map(([x, y]) => toItemLocal(it, x, y));
    const near = (a, c) => !(Math.max(a[0], c[0]) < b[0] - m || Math.max(a[1], c[1]) < b[1] - m || Math.min(a[0], c[0]) > b[2] + m || Math.min(a[1], c[1]) > b[3] + m);
    if (L.length === 1) return near(L[0], L[0]) ? [{ r: r2(lr), p: [r2(L[0][0]), r2(L[0][1])] }] : [];
    const out = []; let run = null;
    for (let i = 1; i < L.length; i++) {
      if (near(L[i - 1], L[i])) { if (!run) { run = [r2(L[i - 1][0]), r2(L[i - 1][1])]; out.push({ r: r2(lr), p: run }); } run.push(r2(L[i][0]), r2(L[i][1])); }
      else run = null;
    }
    return out;
  }
  // точки самих чернил объекта (в его координатах): по средней линии и поперёк толщины, у залитых — и внутри
  function inkSamples(it) {
    if (it._ink) return it._ink;
    const out = [];
    const line = (pts, hwOf) => {
      if (!pts.length) return;
      // поперёк толщины — через каждую единицу доски, чтобы касание края в одну точку не терялось
      const across = (x, y, nx, ny, hw) => { const n = Math.max(2, Math.ceil(2 * hw * 0.98)); for (let j = 0; j <= n; j++) { const k = (-0.98 + (1.96 * j) / n) * hw; out.push([x + nx * k, y + ny * k]); } };
      if (pts.length === 1) { const hw = hwOf(pts[0][2]); for (let a = 0; a < 12; a++) for (const k of [0, 0.5, 0.92]) out.push([pts[0][0] + Math.cos(a * Math.PI / 6) * hw * k, pts[0][1] + Math.sin(a * Math.PI / 6) * hw * k]); return; }
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], c = pts[i], dx = c[0] - a[0], dy = c[1] - a[1], L = Math.hypot(dx, dy); if (L < 1e-9) continue;
        const nx = -dy / L, ny = dx / L, hw = hwOf(((a[2] ?? 1) + (c[2] ?? 1)) / 2), n = Math.max(1, Math.ceil(L / Math.min(1.5, Math.max(0.4, hw * 0.45))));
        for (let j = 0; j < n; j++) across(a[0] + (dx * j) / n, a[1] + (dy * j) / n, nx, ny, hw);
      }
      // последняя точка и круглые концы линии
      const e = pts[pts.length - 1]; out.push([e[0], e[1]]);
      for (const end of [pts[0], e]) { const hwe = hwOf(end[2]); for (let a = 0; a < 24; a++) for (const k of [0.35, 0.7, 0.98]) out.push([end[0] + Math.cos(a * Math.PI / 12) * hwe * k, end[1] + Math.sin(a * Math.PI / 12) * hwe * k]); }
    };
    if (it.type === 'stroke') {
      const thin = it.kind === 'pen' ? (it.thin ?? 0.5) : 0;
      line(decodePts(it), (p) => it.size * Math.max(0.05, 0.5 - thin * (0.5 - (p ?? 1))));
    } else if (it.type === 'region') {
      const step = Math.max(1,Math.max(it.w,it.h)/80);
      for (let x=0;x<it.w;x+=step) for (let y=0;y<it.h;y+=step)
        if (hitItem(it,it.x+x*it.s,it.y+y*it.s,0)) out.push([x,y]);
    } else if (it.type === 'text' || it.type === 'tex') { // текст и формулы: вся их рамка
      const b = contentBox(it), st = Math.max(0.75, Math.min(b[2] - b[0], b[3] - b[1]) / 30);
      for (let x = b[0]; x <= b[2]; x += st) for (let y = b[1]; y <= b[3]; y += st) out.push([x, y]);
    } else {
      const plain = rotOf(it) ? { ...it, rot: 0, _lb: undefined } : it;
      for (const pc of shapePolys(plain).polys) line(pc.pts, () => pc.w / 2);
      const filled = isFilled(it);
      if (filled) { const b = contentBox(it), st = Math.max(1, Math.min(b[2] - b[0], b[3] - b[1]) / 40); for (let x = b[0]; x <= b[2]; x += st) for (let y = b[1]; y <= b[3]; y += st) if (hitItem({ ...plain, x: 0, y: 0, s: 1, cuts: undefined }, x, y, 0)) out.push([x, y]); }
    }
    it._ink = out; return out;
  }
  // от объекта ничего не осталось — его удаляем совсем (залитые фигуры с рисунком внутри не трогаем)
  function inkGone(it, cuts) {
    if (it.type === 'fig' && it.fill) return false;
    const S0 = inkSamples(it); if (!S0.length) return false;
    for (const q of S0) if (!inCuts(cuts, q[0], q[1])) return false;
    return true;
  }
  // состояние точного стирания: задетые линии и фигуры (для вырезов), задетые прочие объекты (удаляются), путь
  function preciseState() { return { ids: new Set(), hidden: new Set(), trail: [], r: eraseR(), sweep: makeWholeEraser(true) }; }
  function preciseStep(st, a, b) {
    st.trail.push([b[0], b[1]]);
    const tmp = new Set(), skip = { has: (id) => st.ids.has(id) || st.hidden.has(id) };
    st.sweep(a, b, st.r, tmp, skip);
    for (const id of tmp) { const it = items.get(id); if (it) (CUTTABLE.has(it.type) ? st.ids : st.hidden).add(id); }
  }
  // вырезы, которые сейчас рисуются, пока ластик ещё ведут (свой и собеседника)
  function pvCuts(it, rv) {
    let c = null;
    if (S.cutPv && S.cutPv.ids.has(it.id)) c = cutsFor(it, S.cutPv.trail, S.cutPv.r);
    if (rv && rv.cuts) for (const e of rv.cuts) if (e.ids.has(it.id)) (c ||= []).push(...cutsFor(it, e.trail, e.r));
    return c && c.length ? { cuts: c } : undefined;
  }
  function preciseEraserGesture(pt) {
    const st = preciseState();
    S.hidden = st.hidden; S.pieces = null; S.cutPv = st;
    const g = { isEraser: true, sid: uid(), precise: true };
    const rec = [];
    const add = (p) => rec.push([Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round(st.r * 100) / 100]);
    g.pvEraser = () => ({ sid: g.sid, pts: rec });
    let last = pt;
    preciseStep(st, pt, pt); add(pt); invalidate();
    g.move = (p) => { preciseStep(st, last, p); last = p; add(p); invalidate(); };
    g.finalPoint = (p) => { if (p[0] !== last[0] || p[1] !== last[1]) g.move(p); };
    g.end = () => {
      S.hidden = new Set(); S.cutPv = null; S.pieces = null;
      if (!st.ids.size && !st.hidden.size) { invalidate(); return; }
      act(() => {
        for (const id of st.hidden) yItems.delete(id);
        for (const id of st.ids) {
          const it = items.get(id); if (!it) continue;
          const add2 = cutsFor(it, st.trail, st.r); if (!add2.length) continue;
          const cuts = [...(it.cuts || []), ...add2];
          if (inkGone(it, cuts)) yItems.delete(id); else setFields(id, { cuts });
        }
      });
    };
    g.cancel = () => { S.hidden = new Set(); S.cutPv = null; S.pieces = null; invalidate(); };
    return g;
  }
  function eraserGesture(pt) {
    const precise = prefs.eraserPrecise;
    if (!precise) return wholeEraserGesture(pt);
    return preciseEraserGesture(pt);
    S.hidden = new Set(); S.pieces = precise ? new Map() : null;
    let last = pt;
    const g = { isEraser: true, sid: uid(), precise };
    g.pvEraser = () => (precise ? { sid: g.sid, pts: trail } : null);
    const rec = (p) => { trail.push([Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round(eraseR() * 100) / 100]); };
    const trail = []; // точки ластика — собеседник повторяет по ним стирание
    const apply = (wx, wy) => { eraseApply(S, wx, wy, eraseR(), precise); };
    // круги ластика ставим часто (через 0,3 радиуса) — край стёртого ровный, без зубцов
    const step = (p) => {
      const d = Math.hypot(p[0] - last[0], p[1] - last[1]); const r = eraserRadius() / S.view.z;
      const n = Math.max(1, Math.ceil(d / (r * 0.3)));
      for (let i = 1; i <= n; i++) apply(last[0] + ((p[0] - last[0]) * i) / n, last[1] + ((p[1] - last[1]) * i) / n);
      last = p; rec(p); invalidate();
    };
    apply(pt[0], pt[1]); rec(pt); invalidate();
    g.move = (p) => step(p);
    g.end = () => {
      const hidden = S.hidden, pieces = S.pieces;
      S.hidden = new Set(); S.pieces = null;
      if (!hidden.size && !(pieces && pieces.size)) return;
      act(() => {
        for (const id of hidden) yItems.delete(id);
        const born = new Map(); // кусок стёртой линии остаётся под той же шторкой
        const nid = (old) => { const n = uid(); if (!born.has(old)) born.set(old, []); born.get(old).push(n); return n; };
        if (pieces) for (const [id, list] of pieces) {
          const it = items.get(id); if (!it) continue;
          yItems.delete(id);
          if (it.type === 'stroke') { list.forEach((p, k) => addItem({ ...it, id: nid(id), z: it.z + k * 1e-6, pts: encodePts(p, it.q || 10), ...(it.kind === 'dash' && p[0][3] != null ? { doff: p[0][3] } : {}) })); continue; }
          // фигура распалась на куски — каждый кусок становится ломаной того же цвета, толщины и вида
          const base = { page: it.page, x: it.x, y: it.y, s: it.s || 1, color: it.color };
          list.forEach((pc, k) => {
            if (pc.text) { addItem({ ...base, id: nid(id), type: 'text', z: it.z + k * 1e-6, x: it.x + (pc.x - pc.fs * 0.3) * (it.s || 1), y: it.y + (pc.y - pc.fs * 0.6) * (it.s || 1), s: it.s || 1, fs: pc.fs, text: pc.s }); return; }
            addItem({ ...base, id: nid(id), type: 'poly', z: it.z + k * 1e-6, size: pc.w, dash: !!pc.dash, ...(pc.dash ? { doff: pc.pts[0][3] || 0, dfig: pc.dash === 'fig' } : {}), closed: false, pts: pc.pts.map(([x, y]) => [x, y]) });
          });
        }
        if (born.size) for (const sid of shadeIds) {
          const sh = items.get(sid); if (!sh || !sh.cover.some((c) => born.has(c))) continue;
          setFields(sid, { cover: sh.cover.flatMap((c) => born.get(c) || [c]) });
        }
      });
    };
    g.cancel = () => { S.hidden = new Set(); S.pieces = null; };
    return g;
  }
  // «Целиком»: проверяется весь путь ластика между событиями мыши. Линии скрываются только при настоящем касании:
  // заранее по предсказанию браузера не скрываем, иначе линия рядом с ластиком мигает, если рука остановилась.
  function wholeEraserGesture(pt) {
    const sweep = makeWholeEraser();
    const real = new Set();
    S.hidden = real; S.pieces = null;
    let last = pt;
    const g = { isEraser: true, sid: uid(), precise: false, pvEraser: () => null };
    g.move = (p) => {
      const before = real.size;
      sweep(last, p, eraseR(), real);
      last = p;
      if (real.size !== before) invalidate();
    };
    g.move(pt);
    g.finalPoint = (p) => { if (p[0] !== last[0] || p[1] !== last[1]) g.move(p); };
    g.end = () => {
      S.hidden = new Set(); S.pieces = null;
      if (!real.size) return;
      act(() => { for (const id of real) yItems.delete(id); });
    };
    g.cancel = () => { S.hidden = new Set(); S.pieces = null; };
    return g;
  }
  function densify(pts, step) {
    if (pts.length < 2) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]; const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.floor(d / step);
      for (let k = 1; k < n; k++) { const t = k / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
      out.push(b);
    }
    return out;
  }

  // фигуры
  function shapeGesture(pt) {
    const tool = S.tool; const color = prefs.shapeColor || prefs.penColor; const size = sz('shape') * 0.9;
    let cur = pt, shift = false;
    const isFig = tool.startsWith('fig:');
    const clickOnly = () => Math.hypot(cur[3] - pt[3], cur[4] - pt[4]) < 4;
    const geom = () => {
      let [x0, y0] = pt, [x1, y1] = cur;
      if (LINE_TOOLS.has(tool)) {
        if (shift) { const a = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 12)) * (Math.PI / 12); const d = Math.hypot(x1 - x0, y1 - y0); x1 = x0 + d * Math.cos(a); y1 = y0 + d * Math.sin(a); }
        const kind = ARROW_KINDS[tool] ? { type: 'arrow', ...ARROW_KINDS[tool] } : { type: 'line', ...(tool === 'dline' ? { dash: true } : {}) };
        return { ...kind, x: x0, y: y0, x1: 0, y1: 0, x2: x1 - x0, y2: y1 - y0 };
      }
      if (tool === 'circle') { const r = Math.hypot(x1 - x0, y1 - y0); return { type: 'ellipse', center: true, x: x0 - r, y: y0 - r, w: 2 * r, h: 2 * r }; }
      let w = x1 - x0, h = y1 - y0;
      const aspect = isFig ? FIGS[tool.slice(4)]?.aspect : null;
      if (isFig && clickOnly()) { let d = 160 / Math.max(S.view.z, 0.5); let hh = aspect ? d * aspect : d; if (WAVE_KINDS.has(tool.slice(4))) { d *= 1.6; hh *= 0.5; } return { type: 'fig', kind: tool.slice(4), x: x0 - d / 2, y: y0 - hh / 2, w: d, h: hh }; }
      if (aspect) { const m = Math.max(Math.abs(w), Math.abs(h) / aspect); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m * aspect; }
      if (shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
      const box = { x: Math.min(x0, x0 + w), y: Math.min(y0, y0 + h), w: Math.abs(w), h: Math.abs(h) };
      return isFig ? { type: 'fig', kind: tool.slice(4), ...box } : { type: tool, ...box };
    };
    const g = {
      move(p, ev) { cur = p; shift = !!(ev && ev.shiftKey); },
      pvTmp() { return clickOnly() ? [] : [{ ...geom(), color, size, s: 1, id: '_pv' }]; },
      drawOver(c) {
        if (clickOnly()) return; // пока не потянули — ничего не показываем: отпустишь сразу — встанет правильная, потянешь — твоя
        const it = { ...geom(), color, size, s: 1, id: '_preview' };
        drawItem(c, it, null, S.view.z);
        if (tool === 'circle') { c.strokeStyle = color; c.globalAlpha = 0.5; c.lineWidth = 1 / S.view.z; c.setLineDash([6 / S.view.z, 4 / S.view.z]); c.beginPath(); c.moveTo(pt[0], pt[1]); c.lineTo(cur[0], cur[1]); c.stroke(); c.setLineDash([]); c.globalAlpha = 1; }
      },
      end() {
        // щелчок по пустому месту в основной фигуре — к ручке (фигуры из списка ставятся щелчком)
        if (clickOnly() && !isFig) { setTool('pen', { noToggle: true }); return; }
        const id = uid();
        act(() => addItem({ id, page: S.page, z: zTop(S.page), s: 1, color, size, ...geom() }));
        // линии и стрелки обычно рисуют подряд — инструмент остаётся
        // основные фигуры: выделение → щелчок по пустому → снова эта фигура → ещё щелчок → ручка
        if (!LINE_TOOLS.has(tool)) selectNew(id); // выделение → щелчок по пустому месту → ручка
        markJustDrawn(id, tool);
      },
    };
    return g;
  }

  // многоугольник по точкам
  let poly = null; // {pts:[[x,y]], cur:[x,y], t}
  function polyClick(pt) {
    const now = Date.now(); const close = 10 / S.view.z;
    if (!poly) { poly = { pts: [[pt[0], pt[1]]], cur: [pt[0], pt[1]], t: now, color: prefs.shapeColor || prefs.penColor, size: sz('shape') * 0.9 }; invalidate(false); return; }
    const first = poly.pts[0], last = poly.pts[poly.pts.length - 1];
    if (poly.pts.length >= 3 && Math.hypot(pt[0] - first[0], pt[1] - first[1]) < close) { finishPoly(true); return; }
    if (now - poly.t < 350 && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < close) { finishPoly(false); return; }
    poly.pts.push([pt[0], pt[1]]); poly.t = now; invalidate(false);
  }
  function finishPoly(closed) {
    const p = poly; poly = null; invalidate(false);
    if (!p || p.pts.length < 2) return;
    let x0 = Infinity, y0 = Infinity; for (const [x, y] of p.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); }
    const id = uid();
    act(() => addItem({ id, type: 'poly', page: S.page, z: zTop(S.page), x: x0, y: y0, s: 1, color: p.color, size: p.size, closed: closed && p.pts.length >= 3, pts: p.pts.map(([x, y]) => [x - x0, y - y0]) }));
    selectNew(id);
    markJustDrawn(id, 'poly');
  }
  function drawPolyPreview(c) {
    if (!poly) return;
    c.strokeStyle = poly.color; c.lineWidth = poly.size; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath(); poly.pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
    c.globalAlpha = 0.5; c.setLineDash([6 / S.view.z, 4 / S.view.z]); c.beginPath();
    const l = poly.pts[poly.pts.length - 1]; c.moveTo(l[0], l[1]); c.lineTo(poly.cur[0], poly.cur[1]); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    const f = poly.pts[0]; const near = poly.pts.length >= 3 && Math.hypot(poly.cur[0] - f[0], poly.cur[1] - f[1]) < 10 / S.view.z;
    c.fillStyle = near ? '#4c6ef5' : '#fff'; c.strokeStyle = '#4c6ef5'; c.lineWidth = 1.5 / S.view.z;
    for (const [x, y] of poly.pts) { c.beginPath(); c.arc(x, y, 4 / S.view.z, 0, Math.PI * 2); c.fill(); c.stroke(); c.fillStyle = '#fff'; }
  }

  // выделение: клик, рамка/лассо, перенос, масштаб, двойной клик — редактирование
  let lastClick = { t: 0, id: null };
  // ---------- поворот и вершины у одной выделенной фигуры ----------
  // solid — стереометрия (3D), line — отрезок/стрелка (концы), poly — многоугольники (вершины), rot — эллипс и прочее (только поворот)
  const ROT_R = 13; // радиус дуг поворота вокруг углов рамки
  const POLY_FIGS = new Set(['triangle', 'eqtriangle', 'rtriangle', 'square', 'parallelogram', 'trapezoid', 'rhombus', 'pentagon', 'hexagon', 'star']);
  function editKind(it) {
    if (!it || it.locked) return null;
    if (it.type === 'fig' && SOLID_KINDS.has(it.kind)) return 'solid';
    if (it.type === 'line' || it.type === 'arrow') return 'line';
    if (it.type === 'rect' || (it.type === 'poly' && it.pts.length >= 2) || (it.type === 'fig' && POLY_FIGS.has(it.kind))) return 'poly';
    if (it.type === 'ellipse' || it.type === 'fig') return 'rot';
    return null;
  }
  function editSel() { if (S.sel.size !== 1) return null; const it = items.get([...S.sel][0]); const k = editKind(it); return k ? { it, k } : null; }
  const solidSel = () => { const e = editSel(); return e && e.k === 'solid' ? e.it : null; };
  // ---------- правка формы (двойной щелчок): рамки нет, видны вершины, сторону можно тянуть целиком ----------
  const hasShape = (e) => !!e && (e.k === 'poly' || e.k === 'line' || (e.k === 'solid' && solidHandles(e.it).length > 0));
  function shapeSel() {
    if (!S.shapeEdit) return null;
    const e = editSel();
    if (!e || e.it.id !== S.shapeEdit || !hasShape(e)) { S.shapeEdit = null; S.hoverShape = null; return null; }
    return e;
  }
  function setShapeEdit(id) {
    S.shapeEdit = id || null; S.hoverShape = null; S.hoverShapeKey = ''; S.hoverVert = null;
    if (id) S.sel = new Set([id]);
    updateSelBar(); invalidate(false); updateCursor();
  }
  function editEdges(it, k) {
    if (k === 'solid') return solidEdges(it);
    if (k !== 'poly') return [];
    const n = polyLocal(it).length, closed = it.type !== 'poly' || !!it.closed;
    const E = []; for (let i = 0; i < n - 1; i++) E.push([i, i + 1]);
    if (closed && n > 2) E.push([n - 1, 0]);
    return E;
  }
  // сдвиг стороны: свободно; Shift — только по горизонтали или вертикали
  function alongEdge(dx, dy, a, b, ev) {
    if (ev && ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    return [dx, dy];
  }
  const segDist = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  // что под курсором в режиме правки формы: вершина (10 px) или сторона (7 px)
  function shapeHit(e, x, y) {
    const V = editVerts(e.it, e.k).map((v) => ({ i: v.i, p: toScreen(v.w[0], v.w[1]) }));
    let best = null, bd = 10;
    for (const v of V) { const d = Math.hypot(v.p[0] - x, v.p[1] - y); if (d < bd) { bd = d; best = { mode: 'vertex', i: v.i }; } }
    if (best) return best;
    const P = new Map(V.map((v) => [v.i, v.p])); bd = 7;
    for (const [a, b] of editEdges(e.it, e.k)) { const pa = P.get(a), pb = P.get(b); if (!pa || !pb) continue; const d = segDist([x, y], pa, pb); if (d < bd) { bd = d; best = { mode: 'edge', a, b }; } }
    return best;
  }
  // точки на всех вершинах; та, что под курсором (или концы стороны) — залитые, сторона подсвечена
  function drawShapeOverlay(c, it, k, hot) {
    const V = new Map(editVerts(it, k).map((v) => [v.i, toScreen(v.w[0], v.w[1])]));
    c.save(); c.lineCap = 'round';
    if (hot && hot.mode === 'edge') { const a = V.get(hot.a), b = V.get(hot.b); if (a && b) { c.strokeStyle = 'rgba(76,110,245,.5)'; c.lineWidth = 6; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke(); } }
    for (const [i, p] of V) {
      const on = hot && (hot.mode === 'vertex' ? hot.i === i : hot.mode === 'edge' && (hot.a === i || hot.b === i));
      c.fillStyle = on ? '#4c6ef5' : '#fff'; c.strokeStyle = on ? '#fff' : '#4c6ef5'; c.lineWidth = 2;
      c.beginPath(); c.arc(p[0], p[1], on ? 6 : 4.5, 0, Math.PI * 2); c.fill(); c.stroke();
    }
    c.restore();
  }
  // вершины многоугольника в его собственных координатах
  function polyLocal(it) {
    if (it.type === 'rect') return [[0, 0], [it.w, 0], [it.w, it.h], [0, it.h]];
    if (it.type === 'poly') return it.pts;
    return figPrims(it).filter((p) => p.t === 'l').map((p) => [p.a[0] * it.w, p.a[1] * it.h]);
  }
  function editVerts(it, k) { // [{i, w:[x,y] мир}]
    const s = it.s || 1, W = (px, py) => [it.x + px * s, it.y + py * s];
    if (k === 'line') return [{ i: 0, w: W(it.x1, it.y1) }, { i: 1, w: W(it.x2, it.y2) }];
    if (k === 'poly') return polyLocal(it).map(([px, py], i) => ({ i, w: W(px, py) }));
    if (k === 'solid') return solidHandles(it).map(({ i, p }) => ({ i, w: W(p[0], p[1]) }));
    return [];
  }
  function editHandlesScreen(e) {
    const bb = selectionBox(); const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]); const P = selPad();
    const big = x1 - x0 > 34 || y1 - y0 > 34;
    const corners = [[x0 - P, y0 - P], [x1 + P, y0 - P], [x1 + P, y1 + P], [x0 - P, y1 + P]];
    return {
      corners, rot: corners.map(([x, y], k) => { const m = [-3, -1, 1, 3][k] * Math.PI / 4; return [x + ROT_R * Math.cos(m), y + ROT_R * Math.sin(m)]; }), // середина дуги
      orbit: e.k === 'solid' ? [(x0 + x1) / 2, y1 + selPad() + 26] : null, c: [(x0 + x1) / 2, (y0 + y1) / 2],
      verts: e.k === 'line' ? editVerts(e.it, e.k).map((v) => ({ i: v.i, p: toScreen(v.w[0], v.w[1]) })) : [],
    };
  }
  function editHit(e, x, y) {
    const H = editHandlesScreen(e); const d = (p) => Math.hypot(p[0] - x, p[1] - y);
    let best = null, bd = 9;
    for (const v of H.verts) { const dv = d(v.p); if (dv < bd) { bd = dv; best = { mode: 'vertex', i: v.i }; } }
    const hs = handles(selectionBox()).filter(Boolean); // ручка размера ближе вершины — значит, тянут размер
    if (best && hs.some((h) => d(h) < bd)) best = null;
    if (best) return best;
    // поворот — зона чуть снаружи угла рамки (на самом квадратике — изменение размера)
    if (hs.some((h) => Math.abs(h[0] - x) < 8 && Math.abs(h[1] - y) < 8)) return null;
    const out = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = 0; k < 4; k++) {
      const [cx, cy] = H.corners[k], dc = Math.hypot(x - cx, y - cy);
      if (dc > 4 && dc < ROT_ZONE && (x - cx) * out[k][0] > -6 && (y - cy) * out[k][1] > -6) return { mode: 'roll', c: H.c, k };
    }
    if (H.orbit && d(H.orbit) < 12) return { mode: 'orbit' };
    return null;
  }
  const solidHit = (it, x, y) => editHit({ it, k: 'solid' }, x, y);
  function drawEditHandles(c, e) {
    const H = editHandlesScreen(e);
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    if (H.orbit) {
      const [ox, oy] = H.orbit;
      c.fillStyle = '#fff'; c.strokeStyle = '#4c6ef5'; c.lineWidth = 1.4; c.beginPath(); c.arc(ox, oy, 10, 0, Math.PI * 2); c.fill(); c.stroke();
      c.lineWidth = 1.6; c.beginPath(); c.ellipse(ox, oy, 6, 2.6, 0, 0.3, Math.PI * 2 - 0.7); c.stroke();
      c.beginPath(); c.moveTo(ox + 3.4, oy - 4.4); c.lineTo(ox + 6.2, oy - 1.2); c.lineTo(ox + 2.6, oy); c.stroke();
      c.beginPath(); c.moveTo(ox, oy - 6); c.lineTo(ox, oy + 6); c.stroke();
    }
    for (const v of H.verts) {
      const hot = S.hoverVert && S.hoverVert.id === e.it.id && S.hoverVert.i === v.i;
      if (e.k === 'line' && !hot) continue; // у линии точки на концах не рисуем — их видно, когда подводишь курсор
      c.fillStyle = hot ? '#4c6ef5' : '#fff'; c.strokeStyle = hot ? '#fff' : '#4c6ef5'; c.lineWidth = 2;
      c.beginPath(); c.arc(v.p[0], v.p[1], hot ? 6 : 4.5, 0, Math.PI * 2); c.fill(); c.stroke();
    }
    c.restore();
  }
  // Точка вершины, за которую тянут: крупная, залитая, ровно на вершине
  function vertexDot(c, x, y) { c.save(); c.fillStyle = '#4c6ef5'; c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 6, 0, Math.PI * 2); c.fill(); c.stroke(); c.restore(); }
  function drawAngleTag() {} // подписи угла при повороте нет — не нужна
  // Поворот и вершины у плоских фигур
  function editGesture(e, hit, pt) {
    if (e.k === 'solid') return solidGesture(e.it, hit, pt);
    const it = e.it, k = e.k, s = it.s || 1;
    const { _lb, _segs, _sv, _pts, _path, ...clean } = it;
    const V0 = editVerts(it, k).map((v) => v.w);
    const wc = toWorld(hit.c ? hit.c[0] : 0, hit.c ? hit.c[1] : 0);
    const ang = (p) => Math.atan2(p[1] - wc[1], p[0] - wc[0]) * 180 / Math.PI;
    const rot0 = it.rot || 0;
    let tmp = clean, moved = false, shown = 0, last = pt, lock = false, lockLine = null;
    S.hidden = new Set([it.id]); invalidate();
    const inShape = S.shapeEdit === it.id;
    cvOver.style.cursor = hit.mode === 'vertex' ? 'none' : hit.mode === 'edge' ? moveCursor() : rotateCursor(hit.k);
    // центр вращения многоугольника и отрезка — середина рамки вершин
    const vc = (() => { const xs = V0.map((q) => q[0]), ys = V0.map((q) => q[1]); return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; })();
    const rotW = (W, d) => { const r = d * Math.PI / 180, c = Math.cos(r), si = Math.sin(r); return W.map(([x, y]) => [vc[0] + (x - vc[0]) * c - (y - vc[1]) * si, vc[1] + (x - vc[0]) * si + (y - vc[1]) * c]); };
    const fromWorld = (W) => {
      if (k === 'line') return { ...clean, x1: (W[0][0] - it.x) / s, y1: (W[0][1] - it.y) / s, x2: (W[1][0] - it.x) / s, y2: (W[1][1] - it.y) / s };
      // многоугольник: прямоугольник и фигуры из списка становятся многоугольником по вершинам
      const x0 = Math.min(...W.map((q) => q[0])), y0 = Math.min(...W.map((q) => q[1]));
      const out = { id: it.id, type: 'poly', page: it.page, z: it.z, x: x0, y: y0, s: 1, color: it.color, size: it.size, closed: it.type === 'poly' ? !!it.closed : true, pts: W.map(([x, y]) => [x - x0, y - y0]) };
      if (it.dash) { out.dash = true; if (it.doff) out.doff = it.doff; if (it.dfig) out.dfig = true; }
      if (it.fill) { out.fill = true; if (it.fillColor) out.fillColor = it.fillColor; if (it.fo != null) out.fo = it.fo; }
      const fk = it.type === 'fig' ? it.kind : it.type === 'rect' ? 'rect' : it.fk; if (fk) out.fk = fk;
      return out;
    };
    return {
      hideSel: true,
      pvTmp: () => [tmp],
      move(p, ev) {
        moved = true; last = p;
        if (hit.mode === 'vertex') {
          const W = V0.map((q) => q.slice()); let nx = V0[hit.i][0] + p[0] - pt[0], ny = V0[hit.i][1] + p[1] - pt[1];
          lock = false;
          if (k === 'line') {
            // конец ведут вдоль самой линии — он прилипает к её направлению, наклон не меняется (линию удобно удлинить или укоротить)
            const o = V0[1 - hit.i], ux = V0[hit.i][0] - o[0], uy = V0[hit.i][1] - o[1], u = Math.hypot(ux, uy) || 1;
            const ex = ux / u, ey = uy / u, along = (nx - o[0]) * ex + (ny - o[1]) * ey, off = Math.abs((nx - o[0]) * ey - (ny - o[1]) * ex);
            const a0 = Math.atan2(uy, ux), L = Math.hypot(nx - o[0], ny - o[1]), a = Math.atan2(ny - o[1], nx - o[0]);
            let dA = Math.abs(a - a0) % Math.PI; dA = Math.min(dA, Math.PI - dA);
            if (ev && ev.shiftKey) { // Shift — своё направление, если тянут примерно по нему, иначе шаг 15°
              if (dA < Math.PI / 18) lock = true;
              else { const q = Math.round(a / (Math.PI / 12)) * (Math.PI / 12); nx = o[0] + L * Math.cos(q); ny = o[1] + L * Math.sin(q); }
            } else if (off * S.view.z < 7 && Math.abs(along) * S.view.z > 10) lock = true;
            if (lock) { nx = o[0] + along * ex; ny = o[1] + along * ey; lockLine = [o, ex, ey]; }
          }
          W[hit.i] = [nx, ny]; tmp = fromWorld(W);
        } else if (hit.mode === 'edge') { // сторона едет целиком, остальное на месте; Shift — только по горизонтали или вертикали
          let [dx, dy] = alongEdge(p[0] - pt[0], p[1] - pt[1], V0[hit.a], V0[hit.b], ev);
          const W = V0.map((q) => q.slice()); for (const j of [hit.a, hit.b]) W[j] = [V0[j][0] + dx, V0[j][1] + dy];
          tmp = fromWorld(W);
        } else {
          let d = ang(p) - ang(pt); if (d > 180) d -= 360; if (d < -180) d += 360;
          if (k === 'rot') { let r = rot0 + d; if (ev && ev.shiftKey) r = Math.round(r / 15) * 15; tmp = { ...clean, rot: Math.round(r * 10) / 10 }; shown = r; }
          else { if (ev && ev.shiftKey) d = Math.round(d / 15) * 15; tmp = fromWorld(rotW(V0, d)); shown = d; }
        }
        invalidate(false);
      },
      drawOver(c) { drawItem(c, tmp, null, S.view.z); },
      drawScreen(c) {
        if (inShape) drawShapeOverlay(c, tmp, k, hit);
        else if (hit.mode === 'vertex') {
          const v = editVerts(tmp, k)[hit.i] || null;
          if (v && lock && lockLine) { // пунктир продолжает линию: видно, что конец идёт строго по ней
            const [o, ex, ey] = lockLine, R = 4000 / S.view.z, A = toScreen(o[0] - ex * R, o[1] - ey * R), B = toScreen(o[0] + ex * R, o[1] + ey * R);
            c.save(); c.strokeStyle = 'rgba(76,110,245,.55)'; c.lineWidth = 1; c.setLineDash([5, 5]); c.beginPath(); c.moveTo(A[0], A[1]); c.lineTo(B[0], B[1]); c.stroke(); c.restore();
          }
          if (v) vertexDot(c, ...toScreen(v.w[0], v.w[1]));
        }
      },
      end() {
        S.hidden = new Set(); updateCursor();
        if (!moved) { invalidate(); return; }
        act(() => {
          if (tmp.type === 'poly' && it.type !== 'poly') { yItems.delete(it.id); addItem(tmp); } // стал многоугольником — тот же id, выделение остаётся
          else if (tmp.type === 'poly') setFields(it.id, { x: tmp.x, y: tmp.y, s: 1, pts: tmp.pts });
          else if (k === 'line') setFields(it.id, { x1: tmp.x1, y1: tmp.y1, x2: tmp.x2, y2: tmp.y2 });
          else setFields(it.id, { rot: tmp.rot });
        });
        S.sel = new Set([it.id]); invalidate();
      },
      cancel() { S.hidden = new Set(); invalidate(); },
    };
  }
  // Поворот на доске (roll), поворот в пространстве (orbit), перетаскивание вершины (vertex). Shift — шаг 15°.
  function solidGesture(it, hit, pt) {
    const base = prepared(it); const v0 = viewOf(base); const s = it.s || 1;
    let tmp = base, moved = false, lastS = [pt[3], pt[4]];
    S.hidden = new Set([it.id]); invalidate();
    const snap = (a, ev) => (ev && ev.shiftKey ? Math.round(a / 15) * 15 : Math.round(a * 10) / 10);
    const wc = hit.c ? toWorld(hit.c[0], hit.c[1]) : null;
    const ang = (p) => Math.atan2(p[1] - wc[1], p[0] - wc[0]) / (Math.PI / 180);
    const inShape = S.shapeEdit === it.id;
    cvOver.style.cursor = hit.mode === 'vertex' ? 'none' : hit.mode === 'edge' ? moveCursor() : hit.mode === 'roll' ? rotateCursor(hit.k) : 'grabbing';
    return {
      hideSel: true,
      pvTmp: () => [tmp],
      move(p, ev) {
        moved = true; lastS = [p[3], p[4]];
        if (hit.mode === 'vertex') {
          const m = moveVertex(base, hit.i, (p[0] - pt[0]) / s, (p[1] - pt[1]) / s);
          const pin = solidHandles(base).find((h) => h.i !== hit.i)?.i ?? 'c';
          tmp = { ...base, ...reproject(base, v0, m, pin) };
        } else if (hit.mode === 'edge') { // ребро едет целиком; Shift — только по горизонтали или вертикали
          const H0 = solidHandles(base), pa = H0.find((h) => h.i === hit.a)?.p, pb = H0.find((h) => h.i === hit.b)?.p;
          const [dx, dy] = alongEdge(p[0] - pt[0], p[1] - pt[1], pa, pb, ev);
          let m = moveVertex(base, hit.a, dx / s, dy / s); m = moveVertex({ ...base, m }, hit.b, dx / s, dy / s);
          const pin = solidHandles(base).find((h) => h.i !== hit.a && h.i !== hit.b)?.i ?? 'c';
          tmp = { ...base, ...reproject(base, v0, m, pin) };
        } else if (hit.mode === 'roll') {
          let d = ang(p) - ang(pt); if (d > 180) d -= 360; if (d < -180) d += 360;
          tmp = { ...base, ...reproject(base, { ...v0, roll: snap(v0.roll - d, ev) }, base.m) };
        } else {
          const dx = (p[3] - pt[3]), dy = (p[4] - pt[4]);
          tmp = { ...base, ...reproject(base, { ...v0, yaw: snap(v0.yaw - dx * 0.6, ev), pitch: Math.max(-85, Math.min(85, snap(v0.pitch + dy * 0.4, ev))) }, base.m) };
        }
        delete tmp._sv; invalidate(false);
      },
      drawOver(c) { drawItem(c, tmp, null, S.view.z); },
      drawScreen(c) {
        if (inShape) drawShapeOverlay(c, tmp, 'solid', hit);
        else if (hit.mode === 'vertex') { const h = solidHandles(tmp).find((q) => q.i === hit.i); if (h) { const ss = tmp.s || 1; vertexDot(c, ...toScreen(tmp.x + h.p[0] * ss, tmp.y + h.p[1] * ss)); } }
      },
      end() {
        S.hidden = new Set(); updateCursor();
        if (!moved) { invalidate(); return; }
        const r4 = (x) => Math.round(x * 1e4) / 1e4;
        act(() => setFields(it.id, { m: tmp.m.map((q) => q.map(r4)), yaw: tmp.yaw, pitch: tmp.pitch, roll: tmp.roll, x: tmp.x, y: tmp.y, w: tmp.w, h: tmp.h }));
      },
      cancel() { S.hidden = new Set(); invalidate(); },
    };
  }
  function selectGesture(pt, e) {
    const [sx, sy] = [pt[3], pt[4]];
    const sm = shapeSel();
    if (sm) { const h = shapeHit(sm, sx, sy); if (h) return editGesture(sm, h, pt); }
    else { const es = editSel(); if (es) { const h = editHit(es, sx, sy); if (h) return editGesture(es, h, pt); } }
    // ручки масштаба (в режиме правки формы их нет)
    if (S.sel.size && !sm) {
      const bb = selectionBox();
      const hs = handles(bb);
      const hi = handleAt(bb, sx, sy);
      if (hi < 0) { const rk = rotCornerAt(bb, sx, sy); if (rk >= 0) return rotateGesture(pt, bb, rk); }
      // масштаб считаем от рамки самой геометрии (без запаса на толщину линий) — размеры точные, ничего не «уплывает»
      let gb = null;
      for (const id of S.sel) { const it = items.get(id); if (!it) continue; const w = geomWorldBox(it); gb = gb ? [Math.min(gb[0], w[0]), Math.min(gb[1], w[1]), Math.max(gb[2], w[2]), Math.max(gb[3], w[3])] : w; }
      if (hi >= 0 && gb) { bb[0] = gb[0]; bb[1] = gb[1]; bb[2] = gb[2]; bb[3] = gb[3]; }
      if (hi >= 4) {
        // сторона: растягиваем только по одной оси, противоположная сторона стоит на месте
        const vert = hi === 4 || hi === 6;
        const ax = hi === 7 ? bb[2] : bb[0], ay = hi === 4 ? bb[3] : bb[1];
        // край следует за курсором ровно на столько, на сколько его сдвинули
        const len0 = (vert ? bb[3] - bb[1] : bb[2] - bb[0]) || 1;
        const dir = hi === 4 || hi === 7 ? -1 : 1;
        S.ov = { ids: new Set(S.sel), ax, ay, kx: 1, ky: 1, dx: 0, dy: 0 };
        cvOver.style.cursor = handleCursor(hi);
        return {
          move(p) {
            const k = (len0 + dir * (vert ? p[1] - pt[1] : p[0] - pt[0])) / len0;
            if (vert) S.ov.ky = clamp(k, 0.03, 50); else S.ov.kx = clamp(k, 0.03, 50);
            invalidate();
          },
          end() {
            const ov = S.ov; S.ov = null; updateCursor();
            if (Math.abs(ov.kx - 1) < 1e-3 && Math.abs(ov.ky - 1) < 1e-3) return;
            act(() => { for (const id of ov.ids) { const it = items.get(id); if (it) setFields(id, SCALE_BAKED.has(it.type) ? bakeShape(it, ov.kx, ov.ky, ov.ax, ov.ay) : bakeStretch(it, ov)); } });
          },
          cancel() { S.ov = null; },
        };
      }
      if (hi >= 0) {
        const ax = hi === 0 || hi === 3 ? bb[2] : bb[0], ay = hi === 0 || hi === 1 ? bb[3] : bb[1];
        const cx = hi === 0 || hi === 3 ? bb[0] : bb[2], cy = hi === 0 || hi === 1 ? bb[1] : bb[3];
        const g0 = Math.hypot(cx - ax, cy - ay) || 1, d0 = Math.hypot(pt[0] - ax, pt[1] - ay);
        S.ov = { ids: new Set(S.sel), ax, ay, k: 1, dx: 0, dy: 0 };
        cvOver.style.cursor = handleCursor(hi);
        return {
          move(p) { const d = Math.hypot(p[0] - ax, p[1] - ay); S.ov.k = clamp((g0 + d - d0) / g0, 0.05, 50); invalidate(); },
          end() {
            const ov = S.ov; S.ov = null; updateCursor();
            if (Math.abs(ov.k - 1) < 1e-3) return;
            act(() => { for (const id of ov.ids) { const it = items.get(id); if (!it) continue; if (SCALE_BAKED.has(it.type)) { setFields(id, bakeShape(it, ov.k, ov.k, ov.ax, ov.ay)); continue; } const t = itemTransform(it, ov); setFields(id, { x: t.x, y: t.y, s: t.s }); } });
          },
          cancel() { S.ov = null; },
        };
      }
    }
    const hit = topHit(pt[0], pt[1], 7, e.altKey);
    const now = Date.now();
    // двойной щелчок — по линии фигуры или внутри её рамки (у незалитой фигуры середина пустая)
    let dblT = hit;
    if (!dblT && S.sel.size === 1) { const b1 = selectionBox(); if (b1 && pt[0] >= b1[0] && pt[0] <= b1[2] && pt[1] >= b1[1] && pt[1] <= b1[3]) dblT = items.get([...S.sel][0]); }
    if (dblT && lastClick.id === dblT.id && now - lastClick.t < 400) {
      lastClick = { t: 0, id: null };
      if (!dblT.locked && hasShape({ it: dblT, k: editKind(dblT) })) setShapeEdit(S.shapeEdit === dblT.id ? null : dblT.id); // фигура: правка формы вкл/выкл
      else editItem(dblT);
      return null;
    }
    lastClick = { t: now, id: dblT ? dblT.id : null };
    const bb = S.sel.size ? selectionBox() : null;
    const inSel = bb && pt[0] >= bb[0] && pt[0] <= bb[2] && pt[1] >= bb[1] && pt[1] <= bb[3];
    // S.autoBack: id новой фигуры (выделение включилось само) или '*' (выделение на время — после удержания пера)
    if (hit && S.autoBack !== '*' && hit.id !== S.autoBack) S.autoBack = null;
    // щелчок по пустому месту возвращает к ручке
    if (!hit && !inSel && !e.shiftKey && S.autoBack && (S.autoBack === '*' || !S.sel.size || S.sel.has(S.autoBack))) {
      S.sel.clear(); setTool(S.autoBackTool || 'pen', { noToggle: true }); return null;
    }
    if (hit || (inSel && !e.shiftKey)) {
      if (hit) {
        if (e.shiftKey) { if (S.sel.has(hit.id)) S.sel.delete(hit.id); else S.sel.add(hit.id); }
        else if (!S.sel.has(hit.id)) { S.sel.clear(); S.sel.add(hit.id); }
      }
      if (!S.sel.size) return null;
      // Alt + перетаскивание — оставить оригинал на месте и вытащить копию (как в Miro и Figma)
      const canCopy = e.altKey && !(hit && hit.locked);
      S.ov = { ids: new Set(S.sel), dx: 0, dy: 0, copy: canCopy };
      let moved = false;
      return {
        hideSel: false,
        move(p, ev) {
          S.ov.dx = p[0] - pt[0]; S.ov.dy = p[1] - pt[1];
          if (ev && ev.altKey && !(hit && hit.locked)) S.ov.copy = true;
          if (Math.hypot(p[3] - sx, p[4] - sy) > 2) moved = true;
          cvOver.style.cursor = S.ov.copy ? 'copy' : moveCursor();
          invalidate();
        },
        end() {
          const ov = S.ov; S.ov = null; updateCursor();
          if (!moved) { invalidate(); return; }
          if (ov.copy) {
            const ids = []; let z = zTop(S.page);
            act(() => { for (const id of ov.ids) { const it = items.get(id); if (!it) continue; const nid = uid(); ids.push(nid); addItem({ ...it, id: nid, x: it.x + ov.dx, y: it.y + ov.dy, z: z++, locked: false }); } });
            S.sel = new Set(ids); invalidate();
            return;
          }
          act(() => { for (const id of ov.ids) { const it = items.get(id); if (it) setFields(id, { x: it.x + ov.dx, y: it.y + ov.dy }); } });
        },
        cancel() { S.ov = null; },
      };
    }
    // рамка или лассо
    if (!e.shiftKey) S.sel.clear();
    const base = new Set(S.sel);
    const lasso = false; const path = [[pt[0], pt[1]]]; let cur = pt;
    const g = {
      move(p) { cur = p; if (lasso) path.push([p[0], p[1]]); update(); },
      pvMarq: () => [pt[0], pt[1], cur[0], cur[1]],
      drawScreen(c) {
        c.strokeStyle = '#4c6ef5'; c.fillStyle = 'rgba(76,110,245,0.08)'; c.lineWidth = 1;
        if (lasso) { c.beginPath(); path.forEach(([x, y], i) => { const [a, b] = toScreen(x, y); i ? c.lineTo(a, b) : c.moveTo(a, b); }); c.closePath(); c.fill(); c.setLineDash([4, 3]); c.stroke(); c.setLineDash([]); }
        else { const [a, b] = toScreen(pt[0], pt[1]), [a2, b2] = toScreen(cur[0], cur[1]); c.fillRect(a, b, a2 - a, b2 - b); c.strokeRect(a, b, a2 - a, b2 - b); }
      },
      end() { updateSelBar(); },
    };
    const inPoly = (x, y) => { let ins = false; for (let i = 0, j = path.length - 1; i < path.length; j = i++) { const [xi, yi] = path[i], [xj, yj] = path[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
    function update() {
      S.sel = new Set(base);
      const x0 = Math.min(pt[0], cur[0]), x1 = Math.max(pt[0], cur[0]), y0 = Math.min(pt[1], cur[1]), y1 = Math.max(pt[1], cur[1]);
      for (const it of pageItems()) {
        if (it.locked || hiddenByShade(it)) continue;
        // объект выделяется целиком, если рамка (лассо) задела хотя бы его часть
        const b = worldBox(it);
        if (lasso) {
          if (path.length < 3) continue;
          if (it.type === 'stroke') { const s = it.s || 1; if (decodePts(it).some((q) => inPoly(it.x + q[0] * s, it.y + q[1] * s))) S.sel.add(it.id); }
          else if ([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]].some(([x, y]) => inPoly(x, y)) || path.some(([x, y]) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3])) S.sel.add(it.id);
        } else {
          if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
          if (it.type === 'stroke') {
            const s = it.s || 1;
            if (decodePts(it).some((q) => { const X = it.x + q[0] * s, Yy = it.y + q[1] * s; return X >= x0 && X <= x1 && Yy >= y0 && Yy <= y1; })) S.sel.add(it.id);
          } else S.sel.add(it.id);
        }
      }
      invalidate(false);
    }
    return g;
  }
  function editItem(it) {
    if (it.type === 'text' || it.type === 'note') openTextEditor(it);
    else if (it.type === 'tex') openTexEditor(it);
    else if (it.type === 'graph') openGraphEditor(it);
  }

  // ---------- редакторы ----------
  let editorOpen = null;
  function closeEditors(commit) { if (editorOpen) { const e = editorOpen; editorOpen = null; return e.close(commit); } }
  const TEXT_SYMS = [ // ряды → группы
    [['°', '√', 'π', '∞', '±', '·', '×', '÷'], ['≤', '≥', '≠', '≈'], ['∠', '△', '⊥', '∥', '∈', '⇒', '⇔']],
    [['α', 'β', 'γ', 'Δ', 'φ', 'ω', 'λ', 'μ'], ['²', '³', 'ⁿ', '₁', '₂'], ['½', '⅓', '¼', '¾', 'a/b']],
    [['sin', 'cos', 'tg', 'ctg', 'arcsin', 'arccos', 'arctg', 'log', 'ln', 'lim']],
  ];
  function openTextEditor(it, wx, wy) {
    closeEditors(true);
    const isNote = it && it.type === 'note';
    const fs = it ? it.fs : sz('text');
    const s = it ? it.s || 1 : 1;
    const color = it ? it.color : prefs.penColor;
    const x = it ? it.x : wx, y = it ? it.y : wy;
    const ta = el('textarea', { class: 'ed-text' + (isNote ? ' note' : ''), spellcheck: 'false' });
    ta.value = it ? it.text || '' : '';
    const place = () => {
      const [sx, sy] = toScreen(x, y); const z = S.view.z * s;
      ta.style.left = sx + 'px'; ta.style.top = sy + 'px';
      ta.style.fontSize = fs * z + 'px'; ta.style.lineHeight = isNote ? '1.3' : '1.25';
      ta.style.color = color; ta.style.fontFamily = FONT;
      if (isNote) { ta.style.width = it.w * z + 'px'; ta.style.height = it.h * z + 'px'; ta.style.padding = 12 * z + 'px'; ta.style.background = it.bg; }
      else { ta.style.height = '0px'; ta.style.width = '0px'; ta.style.width = Math.max(40, ta.scrollWidth + fs * z) + 'px'; ta.style.height = ta.scrollHeight + 'px'; ta.style.paddingTop = fs * z * 0.1 + 'px'; }
    };
    // готовые символы над полем: щелчок вставляет туда, где курсор (фокус из поля не уходит)
    const insSym = (t) => { const a = ta.selectionStart, b = ta.selectionEnd; ta.value = ta.value.slice(0, a) + t + ta.value.slice(b); ta.setSelectionRange(a + t.length, a + t.length); ta.dispatchEvent(new Event('input')); };
    const symBtn = (t) => (t === 'a/b'
        ? el('button', { class: 'sym frac', title: 'Дробь — откроется формула', onclick: () => { const fx = x, fy = y; closeEditors(true); openTexEditor(null, fx, fy, '\\frac{}{}'); } }, el('span', {}, 'a'), el('span', {}, 'b'))
        : el('button', { class: 'sym' + (/^[a-z]+$/.test(t) ? ' word' : ''), onclick: () => insSym(t) }, t));
    const bar = el('div', { class: 'symbar' }, TEXT_SYMS.map((row) => el('div', { class: 'symrow' }, row.map((grp, gi) => [gi ? el('i', { class: 'symsep' }) : null, ...grp.map(symBtn)]).flat())));
    bar.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
    const placeBar = () => {
      const r = ta.getBoundingClientRect(), bh = bar.offsetHeight || 70;
      bar.style.left = Math.round(clamp(r.left, 8, W - (bar.offsetWidth || 400) - 8)) + 'px';
      bar.style.top = Math.round(r.top - bh - 8 >= 64 ? r.top - bh - 8 : r.bottom + 8) + 'px';
    };
    S.editingId = it ? it.id : null;
    layer.append(ta, bar); place(); placeBar(); ta.focus(); invalidate();
    ta.addEventListener('input', placeBar);
    ta.addEventListener('input', () => { place(); pvMaybeSend(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closeEditors(true); }
      e.stopPropagation();
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (editorOpen && editorOpen.ta === ta) closeEditors(true); }, 0));
    editorOpen = {
      ta, reposition: () => { place(); placeBar(); },
      pv: () => ({ tmp: ta.value ? [isNote ? { ...it, text: ta.value } : { ...(it || { id: '_pvt', type: 'text', page: S.page, x, y, s: 1, fs, color }), text: ta.value }] : [], hidden: it ? [it.id] : [] }),
      close(commit) {
        ta.remove(); bar.remove(); S.editingId = null;
        const text = ta.value.replace(/\s+$/, '');
        if (commit) act(() => {
          if (it && items.has(it.id)) { if (!text && !isNote) yItems.delete(it.id); else setFields(it.id, { text, ...(it.cuts && text !== it.text ? { cuts: null } : {}) }); }
          else if (text) addItem({ id: uid(), type: 'text', page: S.page, z: zTop(S.page), x, y, s: 1, fs, color, text });
        });
        invalidate();
      },
    };
  }

  function floatingPanel(wx, wy, content, cls = '', avoid = null) {
    const p = el('div', { class: 'panel floating ' + cls }, content);
    document.body.append(p);
    const [sx, sy] = wx != null ? toScreen(wx, wy) : [W / 2 - 200, H / 3];
    // окно целиком на экране и не заходит под панель масштаба; когда в нём что-то раскрывается, оно сдвигается
    let moved = false;
    const fit = () => {
      if (!p.isConnected) { ro.disconnect(); return; }
      const r = p.getBoundingClientRect(), tb = toolbar.getBoundingClientRect(), pos = prefs.barPos || 'top';
      const zb = zoomBar.getBoundingClientRect();
      const topLim = pos === 'top' ? tb.bottom + 8 : 60;
      let botLim = pos === 'bottom' ? tb.top - 8 : H - 8;
      // окно не закрывает объект, который в нём правится: справа, слева, снизу или сверху от него — где поместится
      if (avoid && !moved) {
        const a = avoid();
        if (a) for (const [l, t] of [[a[2] + 14, a[1]], [a[0] - 14 - r.width, a[1]], [a[0], a[3] + 12], [a[0], a[1] - 12 - r.height]]) {
          const lb = l + r.width > zb.left - 8 && zb.width ? Math.min(botLim, zb.top - 8) : botLim;
          const ll = clamp(l, 8, Math.max(8, W - r.width - 8)), tt = Math.max(topLim, Math.min(t, lb - r.height));
          if (ll + r.width <= W - 8 && tt + r.height <= lb + 0.5 && !(ll < a[2] && ll + r.width > a[0] && tt < a[3] && tt + r.height > a[1])) { p.style.left = ll + 'px'; p.style.top = tt + 'px'; return; }
        }
      }
      const left = moved ? p.offsetLeft : clamp(sx, 8, W - r.width - 8);
      if (left + r.width > zb.left - 8 && zb.width) botLim = Math.min(botLim, zb.top - 8);
      p.style.left = clamp(left, 8, Math.max(8, W - r.width - 8)) + 'px';
      p.style.top = Math.max(topLim, Math.min(moved ? p.offsetTop : sy + 12, botLim - r.height)) + 'px';
    };
    const ro = new ResizeObserver(fit); ro.observe(p); fit();
    p.addEventListener('pointerdown', (e) => e.stopPropagation());
    // окно можно двигать за заголовок
    const head = p.querySelector('.panel-title');
    if (head) head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; e.preventDefault();
      const ox = e.clientX - p.offsetLeft, oy = e.clientY - p.offsetTop;
      head.setPointerCapture(e.pointerId); head.classList.add('drag');
      const mv = (ev) => { moved = true; p.style.left = clamp(ev.clientX - ox, 8, Math.max(8, W - p.offsetWidth - 8)) + 'px'; p.style.top = clamp(ev.clientY - oy, 8, Math.max(8, H - p.offsetHeight - 8)) + 'px'; };
      const up = () => { head.removeEventListener('pointermove', mv); head.removeEventListener('pointerup', up); head.classList.remove('drag'); };
      head.addEventListener('pointermove', mv); head.addEventListener('pointerup', up);
    });
    p.addEventListener('keydown', (e) => e.stopPropagation());
    return p;
  }

  const TEX_SNIPPETS = [
    ['\\frac{}{}', 'a/b'], ['\\sqrt{}', '√'], ['^{}', 'xⁿ'], ['_{}', 'xₙ'], ['\\vec{}', 'вектор'], ['\\cdot', '·'],
    ['\\Delta', 'Δ'], ['\\alpha', 'α'], ['\\beta', 'β'], ['\\varphi', 'φ'], ['\\omega', 'ω'], ['\\pi', 'π'], ['\\lambda', 'λ'], ['\\mu', 'μ'],
    ['\\le', '≤'], ['\\ge', '≥'], ['\\ne', '≠'], ['\\approx', '≈'], ['\\infty', '∞'], ['\\pm', '±'], ['^\\circ', '°'],
    ['\\sin', 'sin'], ['\\cos', 'cos'], ['\\log_{}', 'log'], ['\\lim_{x\\to }', 'lim'], ['\\int_{}^{}', '∫'], ['\\sum_{}^{}', 'Σ'],
    ['\\begin{cases}  \\\\  \\end{cases}', 'система'], ['\\overline{}', 'отрезок'], ['\\angle ', '∠'], ['\\triangle ', '△'], ['\\parallel', '∥'], ['\\perp', '⊥'],
    ['\\Rightarrow', '⇒'], ['\\Leftrightarrow', '⇔'], ['\\in', '∈'], ['\\mathbb{R}', 'ℝ'], ['\\text{}', 'текст'],
  ];
  // ошибки MathJax по-русски
  function texErrorRu(m) {
    const t = [[/Missing close brace/i, 'Не хватает закрывающей скобки }'], [/Extra close brace|missing open brace/i, 'Лишняя закрывающая скобка }'],
      [/Extra open brace|missing close brace/i, 'Не хватает закрывающей скобки }'], [/Undefined control sequence (\\\S+)/i, 'Неизвестная команда $1'],
      [/Missing argument for (\\\S+)/i, 'У команды $1 не хватает части в фигурных скобках'], [/Double exponent/i, 'Две степени подряд: возьмите степень в фигурные скобки'],
      [/Double subscripts/i, 'Два индекса подряд: возьмите индекс в фигурные скобки'], [/Missing \\right|Extra \\left/i, 'Не хватает \\right к \\left'],
      [/Extra \\right|Missing \\left/i, 'Лишний \\right без \\left'], [/Misplaced &/i, 'Знак & можно ставить только внутри системы или таблицы']];
    for (const [re, ru] of t) { const mm = m.match(re); if (mm) return ru.replace('$1', mm[1] || ''); }
    return 'В формуле ошибка. Проверьте скобки и команды.';
  }
  function openTexEditor(it, wx, wy, init = '') {
    closeEditors(true);
    const fs = it ? it.fs : sz('text') + 6;
    const color = it ? it.color : prefs.penColor;
    const ta = el('textarea', { class: 'inp mono', rows: 3, spellcheck: 'false', placeholder: 'например: F = ma  или  x_{1,2} = \\frac{-b \\pm \\sqrt{D}}{2a}' });
    ta.value = it ? it.tex : init;
    const prev = el('div', { class: 'tex-prev' });
    let texErr = '';
    const upd = () => {
      prev.innerHTML = ''; prev.classList.remove('err'); texErr = '';
      if (!ta.value.trim()) { prev.textContent = 'Здесь будет формула'; return; }
      try {
        const n = window.MathJax.tex2svg(ta.value, { display: true });
        const bad = n.querySelector('[data-mjx-error]');
        if (bad) { texErr = texErrorRu(bad.getAttribute('data-mjx-error') || ''); prev.classList.add('err'); prev.textContent = texErr; return; }
        n.style.color = color; prev.append(n);
      } catch (e) { texErr = texErrorRu(String(e.message || e)); prev.classList.add('err'); prev.textContent = texErr; }
    };
    ta.addEventListener('input', upd);
    const ins = (snip) => {
      const a = ta.selectionStart, b = ta.selectionEnd; const sel = ta.value.slice(a, b);
      const brace = snip.indexOf('{}');
      let txt = snip, caret;
      if (brace >= 0) { txt = snip.slice(0, brace + 1) + sel + snip.slice(brace + 1); caret = a + brace + 1 + sel.length; } else caret = a + snip.length;
      ta.setRangeText(txt, a, b, 'end'); ta.selectionStart = ta.selectionEnd = caret; ta.focus(); upd();
    };
    const commit = () => {
      const tex = ta.value.trim(); let newId = null;
      if (tex && texErr) { prev.classList.remove('shake'); void prev.offsetWidth; prev.classList.add('shake'); ta.focus(); return; }
      act(() => {
        if (it && items.has(it.id)) { if (!tex) yItems.delete(it.id); else setFields(it.id, { tex, ...(it.cuts && tex !== it.tex ? { cuts: null } : {}) }); }
        else if (tex) { newId = uid(); addItem({ id: newId, type: 'tex', page: S.page, z: zTop(S.page), x: wx, y: wy, s: 1, fs, color, tex }); }
      });
      closeEditors(false);
      if (newId) selectNew(newId);
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditors(false); }
    });
    const p = floatingPanel(it ? it.x : wx, it ? worldBox(it)[3] : wy, [
      el('div', { class: 'panel-title' }, it ? 'Изменить формулу' : 'Новая формула', el('span', { class: 'muted small' }, ' — LaTeX, Enter вставить, Shift+Enter новая строка')),
      ta,
      el('div', { class: 'snips' }, TEX_SNIPPETS.map(([s, l]) => el('button', { class: 'snip', title: s, onclick: () => ins(s) }, l))),
      prev,
      el('div', { class: 'row end' }, el('button', { class: 'btn', onclick: () => closeEditors(false) }, 'Отмена'), el('button', { class: 'btn primary', onclick: commit }, it ? 'Сохранить' : 'Вставить')),
    ]);
    upd(); ta.focus();
    if (init && !it) { const k = init.indexOf('{}'); if (k >= 0) ta.setSelectionRange(k + 1, k + 1); }
    ta.addEventListener('input', () => pvMaybeSend());
    editorOpen = { close() { p.remove(); },
      pv: () => ({ tmp: ta.value.trim() ? [{ ...(it || { id: '_pvf', type: 'tex', page: S.page, x: wx, y: wy, s: 1, fs, color }), tex: ta.value }] : [], hidden: it ? [it.id] : [] }) };
  }

  const GRAPH_TPL = [
    ['Прямая', '2x + 1'], ['Парабола', 'x^2 - 2x - 3'], ['Гипербола', '4/x'], ['Корень', 'sqrt(x)'], ['Модуль', '|x - 1|'],
    ['Кубическая', 'x^3 - 3x'], ['Показательная', '2^x'], ['Логарифм', 'ln(x)'], ['sin', 'sin(x)'], ['cos', 'cos(x)'], ['tg', 'tg(x)'],
    ['Арксинус', 'arcsin(x)'], ['Арккосинус', 'arccos(x)'],
    ['Арктангенс', 'arctg(x)'], ['Арккотангенс', 'arcctg(x)'],
    ['Окружность', '(x - 1)^2 + (y + 2)^2 = 9'], ['Эллипс', 'x^2/9 + y^2/4 = 1'], ['Кусочная', 'x^2 + 2, x >= -1; -2x + 1, x < -1'],
    ['Точка', 'A(2; 3)'], ['Прямая x = a', 'x = 2'], ['Неравенство', 'y > x^2 - 4'], ['Полоса', '-1 <= x < 3'],
    ['С параметрами', 'a(x - b)^2 + c'], ['Круг', 'x^2 + y^2 <= 9'],
  ];
  const TRIG_RE = /\b(sin|cos|tg|tan|ctg|cot)\b/;
  const prettyExpr = (c) => c.replace(/\^2/g, '²').replace(/\^3/g, '³').replace(/\^x/g, 'ˣ').replace(/sqrt\(x\)/g, '√x').replace(/>=/g, '≥').replace(/<=/g, '≤').replace(/ - /g, ' − ').replace(/-(\d)/g, '−$1').replace(/; /g, ';  ');
  // старый график (всё в одной строке через «;», цвет первой функции — цвет ручки) → строки со своими цветами
  function graphToV2(it) {
    const rows = graphRows(it);
    const lines = rows.length === 1 && rows[0].err ? String(it.expr || '').split('\n') : rows.map((r) => (r.pieces ? r.pieces.map((q) => q.src).join('; ') : r.src));
    const eq = Math.abs((it.xmax - it.xmin) / it.w - (it.ymax - it.ymin) / it.h) < 0.01 * ((it.xmax - it.xmin) / it.w);
    return { gv: 2, expr: lines.join('\n'), cols: lines.map((_, i) => (rows[i] && rows[i].color) || GRAPH_COLORS[i % 6]), off: [], eq };
  }
  // Масштаб и сдвиг внутри графика: колесо мыши и щипок меняют масштаб, перетаскивание сдвигает, наведение показывает координаты.
  // Работает над выделенным графиком (кроме полосы у края: за неё график переносят) и над графиком, у которого открыто окно.
  // Одно перетаскивание или серия щелчков колеса — один шаг «Отменить».
  let graphEditing = false;
  function graphNav(id, { band = 0, onWrite = null, onDown = null, frame = false, dbl = false } = {}) {
    const cur = () => items.get(id);
    let grouped = false, wheelT = 0;
    const begin = () => { if (graphEditing || grouped) return; grouped = true; undo.stopCapturing(); undo.captureTimeout = 1e9; };
    const end = () => { clearTimeout(wheelT); if (!grouped) return; grouped = false; undo.captureTimeout = 0; undo.stopCapturing(); };
    const write = (f) => { const c = cur(); if (!c) return; begin(); act(() => setFields(id, c.gv === 2 ? f : { ...graphToV2(c), ...f })); onWrite && onWrite(); };
    const localOf = (sx, sy) => { const c = cur(); const [wx2, wy2] = toWorld(sx, sy); return toItemLocal(c, wx2, wy2); };
    const inside = (sx, sy) => {
      const c = cur(); if (!c || c.page !== S.page) return false;
      const [lx, ly] = localOf(sx, sy); const m = band / (S.view.z * (c.s || 1));
      return lx >= m && ly >= m && lx <= c.w - m && ly <= c.h - m;
    };
    const toScr = (c, lx, ly) => { const [x, y] = rotOf(c) ? rotPt(c, lx, ly, 1) : [lx, ly]; const s = c.s || 1; return toScreen((c.x || 0) + x * s, (c.y || 0) + y * s); };
    function zoom(k, fx = 0.5, fy = 0.5) {
      const c = cur(); if (!c) return; const v = graphView(c);
      const span = (v.xmax - v.xmin) * k, hs = (v.ymax - v.ymin) * k;
      if (!(span > 1e-9 && span < 1e12)) return;
      const cx = v.xmin + (v.xmax - v.xmin) * fx, cy = v.ymax - (v.ymax - v.ymin) * fy;
      const xmin = cx - span * fx, ymax = cy + hs * fy;
      write({ xmin, xmax: xmin + span, ymin: ymax - hs, ymax });
    }
    function pan(dlx, dly) { // сдвиг на столько точек графика
      const c = cur(); if (!c) return; const v = graphView(c);
      const ux = (v.xmax - v.xmin) / c.w, uy = (v.ymax - v.ymin) / c.h;
      write({ xmin: c.xmin - dlx * ux, xmax: c.xmax - dlx * ux, ymin: c.ymin + dly * uy, ymax: c.ymax + dly * uy });
    }
    let trace = null, drag = null, dragRaf = 0, moved = false, downXY = null, lastTap = 0, hoverIn = false;
    const ptrs = new Map();
    function startDrag() {
      const P = [...ptrs.values()];
      const c = cur(); const v = graphView(c);
      if (P.length >= 2) {
        const m = [(P[0].x + P[1].x) / 2, (P[0].y + P[1].y) / 2];
        drag = { pinch: true, d: Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y) || 1, l: localOf(...m), v, c };
      } else drag = { pinch: false, l: localOf(P[0].x, P[0].y), v, c };
      trace = null;
    }
    function down(e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return false;
      if (!ptrs.size && !inside(e.clientX, e.clientY)) return false;
      e.preventDefault(); onDown && onDown();
      if (!ptrs.size) { moved = false; downXY = [e.clientX, e.clientY]; }
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { cvOver.setPointerCapture(e.pointerId); } catch {}
      startDrag(); cvOver.style.cursor = 'grabbing';
      return true;
    }
    function applyDrag() {
      dragRaf = 0; if (!drag) return;
      const P = [...ptrs.values()]; const c = cur(); if (!c) return;
      const { v } = drag;
      if (drag.pinch && P.length >= 2) {
        const d = Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y) || 1, k = drag.d / d;
        const m = [(P[0].x + P[1].x) / 2, (P[0].y + P[1].y) / 2];
        // точка графика под пальцами остаётся под пальцами
        const [l0x, l0y] = drag.l, gx = v.xmin + (l0x / c.w) * (v.xmax - v.xmin), gy = v.ymax - (l0y / c.h) * (v.ymax - v.ymin);
        const [lx, ly] = localOf(...m);
        const sx = (v.xmax - v.xmin) * k, sy = (v.ymax - v.ymin) * k;
        if (!(sx > 1e-9 && sx < 1e12)) return;
        const xmin = gx - (lx / c.w) * sx, ymax = gy + (ly / c.h) * sy;
        write({ xmin, xmax: xmin + sx, ymin: ymax - sy, ymax });
      } else if (P.length) {
        const [lx, ly] = localOf(P[0].x, P[0].y);
        const ux = (v.xmax - v.xmin) / c.w, uy = (v.ymax - v.ymin) / c.h;
        const dx = (lx - drag.l[0]) * ux, dy = (ly - drag.l[1]) * uy;
        write({ xmin: drag.c.xmin - dx, xmax: drag.c.xmax - dx, ymin: drag.c.ymin + dy, ymax: drag.c.ymax + dy });
      }
    }
    function move(e) {
      if (!ptrs.has(e.pointerId)) return false;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!moved && downXY && Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) < 4 && ptrs.size < 2) return true; // дрожание руки — ещё не сдвиг
      moved = true;
      if (!dragRaf) dragRaf = requestAnimationFrame(applyDrag);
      return true;
    }
    function up(e) {
      if (!ptrs.has(e.pointerId)) return false;
      ptrs.delete(e.pointerId);
      if (dragRaf) { cancelAnimationFrame(dragRaf); applyDrag(); }
      if (ptrs.size) { startDrag(); return true; }
      drag = null; end(); cvOver.style.cursor = 'grab';
      // двойной щелчок по выделенному графику — окно графика
      if (dbl && !moved) { const now = Date.now(); const prev = Math.max(lastTap, lastClick.id === id ? lastClick.t : 0); if (now - prev < 400) { lastClick = { t: 0, id: null }; lastTap = 0; const c = cur(); if (c) editItem(c); } else lastTap = now; }
      return true;
    }
    function hover(e) {
      if (ptrs.size || e.pointerType === 'touch' || gesture) return;
      const c = cur(); const ins = !!c && inside(e.clientX, e.clientY);
      if (ins !== hoverIn) { hoverIn = ins; if (ins) cvOver.style.cursor = 'grab'; else if (S.tool !== 'select') updateCursor(); }
      if (!ins) { if (trace) { trace = null; invalidate(false); } return; }
      const [lx, ly] = localOf(e.clientX, e.clientY);
      const pk = graphPick(c, lx, ly, 14 / (S.view.z * (c.s || 1)));
      const key = pk ? pk.x + ',' + pk.y : '';
      if (key !== (trace ? trace.key : '')) { trace = pk ? { ...pk, key } : null; invalidate(false); }
    }
    function wheel(e) {
      if (!inside(e.clientX, e.clientY)) return false;
      e.preventDefault();
      const c = cur(); const [lx, ly] = localOf(e.clientX, e.clientY);
      const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? H : 1;
      const dx = e.deltaX * k, dy = e.deltaY * k;
      const looksLikeMouse = e.deltaMode === 1 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Math.abs(e.deltaY - Math.round(e.deltaY)) < 0.01); // при масштабе экрана колесо даёт почти целые шаги
      if (e.ctrlKey || e.metaKey || looksLikeMouse) {
        const f = e.ctrlKey && !looksLikeMouse ? Math.exp(clamp(dy, -60, 60) * 0.01) : dy > 0 ? 1.2 : 1 / 1.2;
        zoom(f, clamp(lx / c.w, 0, 1), clamp(ly / c.h, 0, 1));
      } else { const z = S.view.z * (c.s || 1); pan(-dx / z, -dy / z); }
      trace = null; invalidate(false);
      clearTimeout(wheelT); wheelT = setTimeout(end, 500);
      return true;
    }
    function drawOver(o) {
      const c = cur(); if (!c || c.page !== S.page) return;
      o.save();
      if (frame) { // рамка: этот график сейчас правится
        const P = [[0, 0], [c.w, 0], [c.w, c.h], [0, c.h]].map(([a, b]) => toScr(c, a, b));
        o.strokeStyle = 'rgba(28,126,214,.55)'; o.lineWidth = 2; o.setLineDash([6, 4]);
        o.beginPath(); P.forEach(([a, b], i) => (i ? o.lineTo(a, b) : o.moveTo(a, b))); o.closePath(); o.stroke(); o.setLineDash([]);
      }
      if (trace && !drag) {
        const [a, b] = toScr(c, trace.lx, trace.ly);
        o.beginPath(); o.arc(a, b, 5, 0, Math.PI * 2); o.fillStyle = trace.col; o.fill(); o.lineWidth = 2; o.strokeStyle = '#fff'; o.stroke();
        const label = '(' + fmtCoord(trace.x) + '; ' + fmtCoord(trace.y) + ')';
        o.font = `600 13px ${FONT}`; const tw = o.measureText(label).width;
        let bx = a + 10, by = b - 30; if (bx + tw + 14 > W - 4) bx = a - 10 - tw - 14; if (by < 4) by = b + 10;
        o.fillStyle = 'rgba(255,255,255,.96)'; o.strokeStyle = '#dee2e6'; o.lineWidth = 1;
        o.beginPath(); o.roundRect(bx, by, tw + 14, 22, 6); o.fill(); o.stroke();
        o.fillStyle = '#212529'; o.textBaseline = 'middle'; o.fillText(label, bx + 7, by + 11);
      }
      o.restore();
    }
    function stop() {
      if (dragRaf) cancelAnimationFrame(dragRaf); dragRaf = 0;
      for (const pid of ptrs.keys()) { try { cvOver.releasePointerCapture(pid); } catch {} }
      ptrs.clear(); drag = null; trace = null; end();
    }
    return { id, inside, down, move, up, hover, wheel, drawOver, stop, busy: () => ptrs.size > 0 };
  }
  // выделен один график — внутри него можно сразу двигать и масштабировать
  let selNav = null, navGrab = null;
  function selGraphNav() {
    if (editorOpen || S.tool !== 'select' || S.sel.size !== 1 || S.shapeEdit) return null;
    const id = [...S.sel][0], it = items.get(id);
    if (!it || it.type !== 'graph' || it.locked || it.page !== S.page) return null;
    if (!selNav || selNav.id !== id) { if (selNav) selNav.stop(); selNav = graphNav(id, { band: 12, dbl: true }); }
    return selNav;
  }
  const activeNav = () => (editorOpen && editorOpen.nav) || selGraphNav();

  // Окно графика. Всё, что меняется, сразу видно всем на доске; всё окно — один шаг «Отменить».
  // Пока окно открыто, над графиком колесо и щипок меняют масштаб, перетаскивание сдвигает, наведение показывает точки.
  function openGraphEditor(it0, wx, wy) {
    closeEditors(true);
    undo.stopCapturing(); undo.captureTimeout = 1e9; graphEditing = true;
    let changed = false, touchedView = false;
    const isNew = !it0;
    const id = isNew ? uid() : it0.id;
    if (isNew) {
      act(() => addItem({ id, type: 'graph', gv: 2, page: S.page, z: zTop(S.page), x: wx, y: wy, s: 1, w: 480, h: 360, color: prefs.penColor,
        expr: '', cols: [], off: [], xmin: -6, xmax: 6, ymin: -4.5, ymax: 4.5, eq: true }));
      changed = true;
    }
    const cur = () => items.get(id);
    let it = cur();
    if (S.sel.has(id)) { S.sel.delete(id); invalidate(); } // пока окно открыто, ручки рамки не нужны: внутри графика — сдвиг и масштаб
    let lines = it.gv === 2 ? String(it.expr || '').split('\n') : graphToV2(it).expr.split('\n');
    let cols = it.gv === 2 ? [...(it.cols || [])] : graphToV2(it).cols;
    let off = it.gv === 2 ? [...(it.off || [])] : [];
    if (lines.length === 1 && !lines[0]) lines = [];
    const nextColor = () => {
      const used = GRAPH_COLORS.slice(0, 6).map((c) => cols.filter((q) => q === c).length);
      const k = used.indexOf(Math.min(...used)); return GRAPH_COLORS[k];
    };
    while (cols.length < lines.length) cols.push(GRAPH_COLORS[cols.length % 6]);
    // запись в доску: старый график при первой правке становится новым
    const write = (fields) => {
      const c = cur(); if (!c) { finish(false, true); return; }
      act(() => setFields(id, c.gv === 2 ? fields : { ...graphToV2(c), ...fields }));
      changed = true;
    };
    const writeRows = () => write({ expr: lines.join('\n'), cols: [...cols], off: [...off] });

    // ---------- строки ----------
    const list = el('div', { class: 'grows' });
    const parBox = el('div', { class: 'gpars' });
    const swatchMenu = el('div', { class: 'gswatch', hidden: true });
    let rowEls = [];
    const errAt = (i) => { const r = graphRows(cur() || it)[i]; return r && r.err ? r.err : ''; };
    function buildRows(focusAt = -1, caret = null) {
      list.innerHTML = ''; rowEls = [];
      const n = lines.length + 1; // последняя строка всегда пустая — в неё начинают новую запись
      for (let i = 0; i < n; i++) {
        const ghost = i === lines.length;
        const inp = el('input', { class: 'grow-inp mono', spellcheck: 'false', autocomplete: 'off', value: ghost ? '' : lines[i],
          placeholder: ghost ? (lines.length ? 'Ещё одна запись' : 'Например: x^2 - 2x - 3') : '' });
        const dot = el('button', { class: 'gdot' + (off[i] ? ' off' : ''), 'data-tip': 'Цвет, скрыть', style: `--c:${ghost ? '#ced4da' : cols[i]}`, disabled: ghost });
        const del = el('button', { class: 'gdel', 'data-tip': 'Удалить строку', html: ICONS.trash, hidden: ghost });
        const err = el('div', { class: 'gerr' });
        const row = el('div', { class: 'grow-row' + (ghost ? ' ghost' : '') }, dot, inp, del);
        list.append(el('div', { class: 'grow-wrap' }, row, err));
        rowEls.push({ inp, dot, err });
        inp.addEventListener('input', () => {
          if (ghost && inp.value) { lines.push(inp.value); cols.push(nextColor()); off.push(false); writeRows(); const c = inp.selectionStart; buildRows(i, c); return; }
          if (!ghost) { lines[i] = inp.value; writeRows(); refresh(); }
        });
        inp.addEventListener('blur', () => { if (inp.isConnected) setTimeout(() => paintErrs(true)); });
        inp.addEventListener('focus', () => { lastFocus = i; if (ghost && lines.length && !lines[lines.length - 1].trim()) focusRow(lines.length - 1); }); // пустая строка уже есть — пишем в неё
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) { finish(true); return; }
            if (ghost) { if (!inp.value) finish(true); return; }
            lines.splice(i + 1, 0, ''); cols.splice(i + 1, 0, nextColor()); off.splice(i + 1, 0, false); writeRows(); buildRows(i + 1);
          } else if (e.key === 'Backspace' && !inp.value && !ghost && lines.length) {
            e.preventDefault(); removeRow(i, Math.max(0, i - 1));
          } else if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); focusRow(i - 1); }
          else if (e.key === 'ArrowDown' && i < n - 1) { e.preventDefault(); focusRow(i + 1); }
          else if (e.key === 'Escape') { e.preventDefault(); finish(true); }
        });
        del.addEventListener('click', () => removeRow(i, Math.min(i, lines.length - 2)));
        dot.addEventListener('click', (e) => { e.stopPropagation(); openSwatch(i, dot); });
      }
      refresh();
      if (focusAt >= 0) focusRow(focusAt, caret);
    }
    let lastFocus = 0;
    const focusRow = (i, caret = null) => { const r = rowEls[Math.min(i, rowEls.length - 1)]; if (!r) return; r.inp.focus(); const c = caret == null ? r.inp.value.length : caret; r.inp.setSelectionRange(c, c); };
    function removeRow(i, focusAt) {
      lines.splice(i, 1); cols.splice(i, 1); off.splice(i, 1); writeRows(); buildRows(Math.max(0, focusAt));
    }
    function openSwatch(i, dot) {
      if (!swatchMenu.hidden && swatchMenu.dataset.row === String(i)) { swatchMenu.hidden = true; return; }
      swatchMenu.dataset.row = String(i); swatchMenu.innerHTML = '';
      swatchMenu.append(
        el('div', { class: 'gsw-row' }, GRAPH_COLORS.map((c) => el('button', { class: 'gsw' + (cols[i] === c ? ' on' : ''), style: `--c:${c}`, onclick: () => { cols[i] = c; writeRows(); swatchMenu.hidden = true; buildRows(); } }))),
        el('button', { class: 'gsw-hide', onclick: () => { off[i] = !off[i]; writeRows(); swatchMenu.hidden = true; buildRows(); } }, el('span', { class: 'ic', html: ICONS.eye }), off[i] ? 'Показать на графике' : 'Скрыть с графика'));
      swatchMenu.hidden = false;
      const pr = p.getBoundingClientRect(), dr = dot.getBoundingClientRect();
      swatchMenu.style.left = dr.left - pr.left + 'px'; swatchMenu.style.top = dr.bottom - pr.top + 6 + 'px';
    }
    // ошибки по строкам и ползунки параметров — после каждой правки
    let parKey = null, errTimer = 0;
    // Пока человек печатает в строке, новую ошибку не показываем: «x^» ещё не ошибка, а недописанная запись.
    // Ошибка появляется после паузы или при уходе из строки. Исправленная строка очищается сразу.
    function paintErrs(now = false) {
      clearTimeout(errTimer); let later = false;
      rowEls.forEach((r, i) => {
        const m = i < lines.length && lines[i].trim() ? errAt(i) : '';
        if (m && !now && !r.err.textContent && document.activeElement === r.inp) { later = true; return; }
        r.err.textContent = m; r.inp.classList.toggle('bad', !!m);
      });
      if (later) errTimer = setTimeout(() => { if (p.isConnected) paintErrs(true); }, 1200);
    }
    function refresh() {
      const c = cur(); if (!c) return;
      paintErrs();
      const pars = graphPars(graphRows(c)).sort();
      const key = pars.join(',');
      if (key !== parKey) { parKey = key; buildPars(pars); }
      if (viewOpen) syncView();
    }

    // ---------- параметры ----------
    const anim = new Map(); let animRaf = 0, animWrite = 0;
    const parVals = () => ({ ...((cur() || {}).par || {}) });
    const parRange = (n) => ((cur() || {}).pr || {})[n] || [-10, 10];
    const stepOf = (a, b) => { const r = (b - a) / 200; const p = Math.pow(10, Math.floor(Math.log10(r))); return p * (r / p < 2 ? 1 : r / p < 5 ? 2 : 5); };
    const roundTo = (v, s) => { const d = Math.max(0, -Math.floor(Math.log10(s))); return +(Math.round(v / s) * s).toFixed(Math.min(10, d)); };
    let parEls = {};
    function buildPars(pars) {
      parBox.innerHTML = ''; parEls = {};
      for (const n of [...anim.keys()]) if (!pars.includes(n)) anim.delete(n);
      if (!pars.length) { parBox.hidden = true; return; }
      parBox.hidden = false;
      for (const n of pars) {
        const [a, b] = parRange(n); const v = parVals()[n] ?? 1;
        const val = el('input', { class: 'gp-val mono', value: fmtNum(v), inputmode: 'decimal' });
        const rng = el('input', { type: 'range', class: 'gp-rng', min: a, max: b, step: stepOf(a, b), value: v });
        const play = el('button', { class: 'gp-play', 'data-tip': 'Двигать само', html: anim.has(n) ? ICONS.pause : ICONS.play });
        parBox.append(el('div', { class: 'gp-row' }, el('b', { class: 'gp-n' }, n, ' ='), val, rng, play));
        parEls[n] = { val, rng, play };
        const setPar = (x) => { const pv = parVals(); pv[n] = x; write({ par: pv }); val.value = fmtNum(x); rng.value = x; refresh(); };
        rng.addEventListener('input', () => setPar(roundTo(+rng.value, stepOf(...parRange(n)))));
        // число за пределами ползунка — ползунок сам расширяется, чтобы его вместить
        val.addEventListener('change', () => { const x = parseFloat(val.value.replace(',', '.').replace('−', '-')); if (Number.isFinite(x)) { const [a2, b2] = parRange(n); if (x < a2 || x > b2) { const R = Math.pow(10, Math.ceil(Math.log10(Math.abs(x) + 1e-9))); setRange(n, Math.min(a2, -R), Math.max(b2, R)); } setPar(x); } else val.value = fmtNum(parVals()[n] ?? 1); });
        val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); val.blur(); } });
        play.addEventListener('click', () => {
          if (anim.has(n)) anim.delete(n); else anim.set(n, { dir: 1 });
          play.innerHTML = anim.has(n) ? ICONS.pause : ICONS.play;
          if (anim.size && !animRaf) { animT = performance.now(); animRaf = requestAnimationFrame(animStep); }
        });
      }
    }
    function setRange(n, a, b) {
      const pr = { ...((cur() || {}).pr || {}) }; pr[n] = [a, b]; write({ pr });
      const e = parEls[n]; if (e) { e.rng.min = a; e.rng.max = b; e.rng.step = stepOf(a, b); }
    }
    // анимация: туда и обратно за 6 секунд; в доску пишем не чаще 20 раз в секунду
    let animT = 0;
    function animStep(t) {
      animRaf = 0; if (!anim.size || !cur()) return;
      const dt = Math.min(0.1, (t - animT) / 1000); animT = t;
      const pv = parVals();
      for (const [n, st] of anim) {
        const [a, b] = parRange(n); let x = (pv[n] ?? 1) + st.dir * ((b - a) / 3) * dt;
        if (x >= b) { x = b; st.dir = -1; } if (x <= a) { x = a; st.dir = 1; }
        pv[n] = x;
        const e = parEls[n]; if (e) { e.rng.value = x; e.val.value = fmtNum(roundTo(x, stepOf(a, b))); }
      }
      if (t - animWrite > 50) { animWrite = t; write({ par: pv }); }
      animRaf = requestAnimationFrame(animStep);
    }
    const stopAnim = () => { anim.clear(); if (animRaf) cancelAnimationFrame(animRaf); animRaf = 0; Object.values(parEls).forEach((e) => (e.play.innerHTML = ICONS.play)); };

    // ---------- настройки: только то, что меняет вид графика для всех ----------
    const chk = (label, get, set) => { const c = el('input', { type: 'checkbox' }); c.checked = get(); c.addEventListener('change', () => { set(c.checked); syncView(); }); return { c, row: el('label', { class: 'gchk' }, c, label) }; };
    const fLeg = chk('Подписи формул', () => !cur().nolegend, (v) => write({ nolegend: !v }));
    const fPoi = chk('Нули и вершины с координатами', () => !!cur().pois, (v) => write({ pois: v }));
    const fPi = chk('Деления по x через π', () => !!cur().xpi, (v) => write({ xpi: v }));
    const fGrid = chk('Сетка', () => !cur().nogrid, (v) => write({ nogrid: !v }));
    const axX = el('input', { class: 'inp gax', maxlength: 12, placeholder: 'x' }), axY = el('input', { class: 'inp gax', maxlength: 12, placeholder: 'y' });
    axX.addEventListener('input', () => write({ axx: axX.value.trim() })); axY.addEventListener('input', () => write({ axy: axY.value.trim() }));
    function syncView() {
      const c = cur(); if (!c) return;
      fGrid.c.checked = !c.nogrid; fLeg.c.checked = !c.nolegend; fPoi.c.checked = !!c.pois; fPi.c.checked = !!c.xpi;
      if (document.activeElement !== axX) axX.value = c.axx || ''; if (document.activeElement !== axY) axY.value = c.axy || '';
    }
    const resetView = () => { const c = cur(); write({ xmin: -6, xmax: 6, ymin: -6 * c.h / c.w, ymax: 6 * c.h / c.w, eq: true }); touchedView = true; closeMenus(); };
    const viewMenu = el('div', { class: 'gmenu gview', hidden: true },
      fLeg.row, fPoi.row, fPi.row, fGrid.row,
      el('div', { class: 'axrow' }, el('span', {}, 'Названия осей'), axX, axY),
      el('button', { class: 'btn gv-reset', onclick: resetView }, 'Вернуть начальный масштаб'));
    let viewOpen = false;

    // ---------- шаблоны ----------
    const insTpl = (code) => {
      const at = rowEls.findIndex((r) => r.inp === document.activeElement);
      let i = at >= 0 && at < lines.length && !lines[at].trim() ? at : at >= 0 && at < lines.length ? at + 1 : lines.length;
      if (i === lines.length || lines[i] === undefined) { lines.splice(i, 0, code); cols.splice(i, 0, nextColor()); off.splice(i, 0, false); }
      else if (lines[i].trim()) { lines.splice(i, 0, code); cols.splice(i, 0, nextColor()); off.splice(i, 0, false); }
      else lines[i] = code;
      const c = cur(); const extra = TRIG_RE.test(code) && !c.xpi && !lines.some((l, k) => k !== i && l.trim()) ? { xpi: true } : {};
      write({ expr: lines.join('\n'), cols: [...cols], off: [...off], ...extra });
      buildRows();
      const r = rowEls[i]; r.inp.focus();
      const m = code.match(/(?<![\^a-z])\d+(\.\d+)?/); // первое число, но не степень — можно сразу печатать своё
      if (m) r.inp.setSelectionRange(m.index, m.index + m[0].length); else r.inp.setSelectionRange(code.length, code.length);
    };
    const menus = [];
    const dropdown = (label, menu, onOpen) => {
      const btn = el('button', { class: 'btn ddbtn', onclick: () => {
        const open = menu.hidden; menus.forEach((m) => { m.menu.hidden = true; m.btn.classList.remove('on'); }); viewOpen = false;
        menu.hidden = !open; btn.classList.toggle('on', open); if (open) onOpen?.();
        if (open) { menu.classList.remove('down'); if (menu.getBoundingClientRect().top < 8) menu.classList.add('down'); }
      } }, label, el('span', { class: 'dd-tri' }));
      menus.push({ menu, btn }); return btn;
    };
    const closeMenus = () => { menus.forEach((m) => { m.menu.hidden = true; m.btn.classList.remove('on'); }); viewOpen = false; };
    const tplMenu = el('div', { class: 'gmenu tpls', hidden: true }, GRAPH_TPL.map(([name, code]) => el('button', { class: 'tpl', onclick: () => { closeMenus(); insTpl(code); } }, el('b', {}, name), el('span', {}, prettyExpr(code)))));
    const helpMenu = el('div', { class: 'gmenu ghelp', hidden: true });
    const tplBtn = dropdown('Шаблоны', tplMenu), viewBtn = dropdown('Настройки', viewMenu, () => { viewOpen = true; syncView(); });
    helpMenu.append(el('div', { class: 'small' },
        el('div', {}, el('b', {}, 'x^2 - 3x'), ' или ', el('b', {}, 'y = 2x + 1'), ': график функции'),
        el('div', {}, el('b', {}, 'x^2 + y^2 = 9'), ': кривая, ', el('b', {}, 'x = 3'), ': вертикальная прямая'),
        el('div', {}, el('b', {}, 'A(2; 3)'), ': точка с подписью'),
        el('div', {}, el('b', {}, 'y > x^2'), ', ', el('b', {}, '-1 <= x < 3'), ': область, закрашивается'),
        el('div', {}, el('b', {}, 'x^2, x >= 0; -x, x < 0'), ': кусочная функция в одной строке'),
        el('div', {}, el('b', {}, 'a(x - b)^2'), ': любая другая буква становится параметром с ползунком'),
        el('div', {}, 'Функции: sin cos tg ctg sqrt abs ln lg log, число π пишется как pi, модуль |x|'),
        el('div', { class: 'muted' }, 'Над графиком колесо мыши или два пальца меняют масштаб, перетаскивание сдвигает.')));
    const helpBtn = el('button', { class: 'ghelp-btn', 'data-tip': 'Что можно писать' }, '?');
    helpBtn.addEventListener('pointerdown', (e) => e.stopPropagation()); // заголовок двигает окно, а знак вопроса — нет
    helpBtn.addEventListener('click', () => { const open = helpMenu.hidden; closeMenus(); helpMenu.hidden = !open; helpBtn.classList.toggle('on', open); });
    menus.push({ menu: helpMenu, btn: helpBtn });
    const p = floatingPanel(it.x, worldBox(it)[3], [
      el('div', { class: 'panel-title gtitle' }, el('span', {}, 'График'), helpBtn),
      list, parBox, swatchMenu, tplMenu, viewMenu, helpMenu,
      el('div', { class: 'gfoot' }, tplBtn, viewBtn, el('div', { class: 'grow' }),
        el('button', { class: 'btn', onclick: () => finish(false) }, 'Отмена'),
        el('button', { class: 'btn primary', onclick: () => finish(true) }, 'Готово')),
    ], 'gpanel gv2', () => { const c = cur(); if (!c) return null; const b = worldBox(c); const [a0, b0] = toScreen(b[0], b[1]), [a1, b1] = toScreen(b[2], b[3]); return [a0, b0, a1, b1]; });
    p.addEventListener('pointerdown', (e) => {
      if (!menus.some((m) => m.menu.contains(e.target) || m.btn.contains(e.target))) closeMenus();
      if (!swatchMenu.contains(e.target) && !e.target.closest('.gdot')) swatchMenu.hidden = true;
    });
    buildRows(lines.length ? -1 : 0);
    if (lines.length) focusRow(Math.max(0, lines.length - 1));

    const nav = graphNav(id, { frame: true, onWrite: () => { changed = true; touchedView = true; }, onDown: () => { closeMenus(); swatchMenu.hidden = true; } });

    let done = false;
    function finish(keep, gone = false) {
      if (done) return; done = true;
      stopAnim(); nav.stop();
      if (editorOpen === ed) editorOpen = null;
      p.remove();
      const c = cur();
      const blank = !lines.some((l) => l.trim());
      if (keep && !gone && c && c.gv === 2) {
        // пустые строки при закрытии убираем вместе с их цветами
        const keepIdx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
        if (keepIdx.length !== lines.length) write({ expr: keepIdx.map((i) => lines[i]).join('\n'), cols: keepIdx.map((i) => cols[i]), off: keepIdx.map((i) => !!off[i]) });
      }
      graphEditing = false; undo.captureTimeout = 0; undo.stopCapturing();
      // новый график, в который ничего не написали и который не двигали, после щелчка мимо не оставляем
      const discard = !gone && changed && (!keep || (isNew && blank && !touchedView && keep === 'outside'));
      if (discard) { undo.undo(); undo.redoStack.pop(); } // и «Вернуть» его не воскрешает
      invalidate();
      if (keep && !discard && isNew && cur()) selectNew(id);
      return discard ? 'discarded' : '';
    }
    const ed = {
      graphId: id, nav,
      close(commit) { return finish(commit ? 'outside' : false); },
    };
    editorOpen = ed;
    invalidate(false);
  }

  // ---------- панель действий над выделением ----------
  // только что созданное — сразу выделено, можно тянуть
  // Только что нарисованная фигура (кроме объёмных тел — они и так выделяются): пока человек никуда не нажал,
  // толщина в окне «Фигуры» и цвет на панели меняют её. Колесо и прокрутка доски эту связь не рвут.
  function markJustDrawn(id, tool) {
    const it = items.get(id);
    S.justDrawn = it && !(it.type === 'fig' && SOLID_KINDS.has(it.kind)) ? { id, tool } : null;
  }
  function justDrawnItem() {
    const j = S.justDrawn; if (!j) return null;
    const it = items.get(j.id);
    if (!it || it.page !== S.page || it.locked) { S.justDrawn = null; return null; }
    return it;
  }
  function dropJustDrawn() { lastFill = null; if (S.justDrawn) { S.justDrawn = null; invalidate(false); } }
  function selectNew(id, backTo = null) {
    if (S.tool !== 'select') setTool('select', { noToggle: true });
    S.sel = new Set([id]); S.autoBack = id; S.autoBackTool = backTo; invalidate();
  }
  const KIND_NAMES = { region: 'заливка', text: 'текст', tex: 'формула', graph: 'график', note: 'стикер', image: 'картинка', stroke: 'линия', poly: 'многоугольник', rect: 'прямоугольник', ellipse: 'эллипс', line: 'отрезок', arrow: 'стрелка' };
  const itemName = (i) => (i.type === 'fig' ? (FIGS[i.kind]?.name || 'фигура').toLowerCase() : i.type === 'ellipse' && i.center ? 'окружность' : KIND_NAMES[i.type] || 'объект');
  const SQ3 = Math.sqrt(3) / 2;
  // Равнобедренный / равносторонний из треугольника, нарисованного по точкам
  function triangleFix(it, mode) {
    const P = it.pts.map(([x, y]) => [x, y]);
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // вершина — та, у которой прилежащие стороны ближе всего по длине; основание — напротив
    let best = 0, bestDiff = Infinity;
    for (let i = 0; i < 3; i++) { const a = P[i], b = P[(i + 1) % 3], c = P[(i + 2) % 3]; const diff = Math.abs(d(a, b) - d(a, c)) / Math.max(d(a, b), d(a, c)); if (diff < bestDiff) { bestDiff = diff; best = i; } }
    const A = P[best], B = P[(best + 1) % 3], C = P[(best + 2) % 3];
    const mx = (B[0] + C[0]) / 2, my = (B[1] + C[1]) / 2; const bx = C[0] - B[0], by = C[1] - B[1]; const L = Math.hypot(bx, by) || 1;
    let nx = -by / L, ny = bx / L; // нормаль к основанию в сторону вершины
    const side = (A[0] - mx) * nx + (A[1] - my) * ny; if (side < 0) { nx = -nx; ny = -ny; }
    const hgt = mode === 'eq' ? L * SQ3 : Math.abs(side);
    if (Math.hypot(P[best][0] - (mx + nx * hgt), P[best][1] - (my + ny * hgt)) < 0.75) return null;
    P[best] = [mx + nx * hgt, my + ny * hgt];
    let x0 = Infinity, y0 = Infinity; for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); }
    const s = it.s || 1;
    return { x: it.x + x0 * s, y: it.y + y0 * s, pts: P.map(([x, y]) => [x - x0, y - y0]) };
  }
  // «Выровнять»: каждая фигура возвращается к своим свойствам — параллелограмм снова параллелограмм,
  // прямоугольник — прямоугольник, квадрат — квадрат и т. д. Меняется как можно меньше (лишние вершины не двигаются).
  // undefined — к объекту неприменимо, null — он уже ровный.
  const FIX_NAME = { rect: 'прямоугольник', square: 'квадрат', parallelogram: 'параллелограмм', rhombus: 'ромб', trapezoid: 'трапеция',
    triangle: 'равнобедренный треугольник', eqtriangle: 'равносторонний треугольник', rtriangle: 'прямоугольный треугольник',
    pentagon: 'правильный пятиугольник', hexagon: 'правильный шестиугольник', inscribed: 'равносторонний треугольник', circumscribed: 'равносторонний треугольник',
    circle: 'окружность', ngon: 'правильный многоугольник', solid: 'ровное тело' };
  function regularKind(it) {
    if (it.locked) return null;
    if (it.type === 'ellipse') return it.center ? 'circle' : null;
    if (it.type === 'fig' && SOLID_KINDS.has(it.kind)) return 'solid';
    if (it.type === 'fig') return FIGS[it.kind]?.aspect ? it.kind : null; // у остальных пропорции любые — фигура всегда «та»
    if (it.type === 'poly' && it.closed && it.pts.length >= 3) {
      const n = it.pts.length, fk = it.fk;
      if (fk === 'scalene') return null; // произвольный треугольник «выравнивать» не во что
      const quad = { rect: 1, square: 1, parallelogram: 1, rhombus: 1, trapezoid: 1 }, tri = { triangle: 1, eqtriangle: 1, rtriangle: 1, inscribed: 1, circumscribed: 1 };
      if (fk && quad[fk] && n === 4) return fk;
      if (fk && tri[fk] && n === 3) return fk;
      if ((fk === 'pentagon' && n === 5) || (fk === 'hexagon' && n === 6)) return fk;
      return n === 3 ? 'eqtriangle' : 'ngon'; // свой многоугольник — правильный
    }
    return null;
  }
  const V2 = { sub: (a, b) => [a[0] - b[0], a[1] - b[1]], add: (a, b) => [a[0] + b[0], a[1] + b[1]], mul: (a, k) => [a[0] * k, a[1] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1], len: (a) => Math.hypot(a[0], a[1]) };
  // из нескольких вариантов выбираем тот, где вершины сдвинулись меньше всего
  const nearest = (P, cands) => { let best = null, bd = Infinity; for (const Q of cands) { if (!Q) continue; let d = 0; for (let i = 0; i < P.length; i++) d += (Q[i][0] - P[i][0]) ** 2 + (Q[i][1] - P[i][1]) ** 2; if (d < bd) { bd = d; best = Q; } } return best; };
  function fixQuad(P, kind) {
    const { sub, add, mul, dot, len } = V2;
    const at = (i) => P[(i + 4) % 4];
    const put = (pairs) => { const Q = P.map((p) => p.slice()); for (const [i, q] of pairs) Q[(i + 4) % 4] = q; return Q; };
    const C = [];
    if (kind === 'parallelogram') for (let i = 0; i < 4; i++) C.push(put([[i, add(at(i - 1), sub(at(i + 1), at(i + 2)))]]));
    if (kind === 'rect' || kind === 'square') {
      for (let i = 0; i < 4; i++) {
        const A = at(i), B = at(i + 1), u = sub(B, A), L = len(u) || 1; let nrm = [-u[1] / L, u[0] / L];
        const hC = dot(sub(at(i + 2), A), nrm), hD = dot(sub(at(i + 3), A), nrm);
        let h = (hC + hD) / 2; if (h < 0) { nrm = mul(nrm, -1); h = -h; }
        if (kind === 'square') h = L;
        C.push(put([[i + 2, add(B, mul(nrm, h))], [i + 3, add(A, mul(nrm, h))]]));
      }
    }
    if (kind === 'rhombus') {
      for (let i = 0; i < 2; i++) {
        const A = at(i), B = at(i + 2), m = mul(add(A, B), 0.5), u = sub(B, A), L = len(u) || 1, nrm = [-u[1] / L, u[0] / L];
        const t1 = dot(sub(at(i + 1), m), nrm), t3 = dot(sub(at(i + 3), m), nrm);
        const t = (Math.abs(t1) + Math.abs(t3)) / 2, sg = t1 >= 0 ? 1 : -1;
        C.push(put([[i + 1, add(m, mul(nrm, sg * t))], [i + 3, add(m, mul(nrm, -sg * t))]]));
      }
    }
    if (kind === 'trapezoid') {
      // как в списке фигур: равнобокая трапеция с ровными (горизонтальными) основаниями, большее — снизу.
      // Основания — та пара сторон, что ближе к параллельным; их длины и высота сохраняются, центр остаётся на месте.
      // Если трапецию нарочно повернули на 90°/180°, так и остаётся: направление основания округляется до четверти оборота.
      const dirOf = (i) => { const u = sub(at(i + 1), at(i)); const L = len(u) || 1; return [u[0] / L, u[1] / L]; };
      const par = (i) => Math.abs(dirOf(i)[0] * dirOf(i + 2)[1] - dirOf(i)[1] * dirOf(i + 2)[0]); // 0 — параллельны
      const i0 = par(0) <= par(1) + 1e-9 ? 0 : 1;
      const iB = len(sub(at(i0 + 1), at(i0))) >= len(sub(at(i0 + 3), at(i0 + 2))) ? i0 : i0 + 2; // большая сторона — основание
      const A = at(iB), B = at(iB + 1), Cc = at(iB + 2), D = at(iB + 3);
      const L = len(sub(B, A)), e0 = dirOf(iB);
      const q = Math.round(Math.atan2(e0[1], e0[0]) / (Math.PI / 2)) * (Math.PI / 2);
      const e = [Math.round(Math.cos(q)), Math.round(Math.sin(q))];
      const mB = mul(add(A, B), 0.5), mT = mul(add(Cc, D), 0.5);
      let nrm = [-e[1], e[0]]; if (dot(sub(mT, mB), nrm) < 0) nrm = mul(nrm, -1);
      const hgt = Math.max(4, Math.abs(dot(sub(mT, mB), [-e0[1], e0[0]])));
      const l = Math.min(len(sub(Cc, D)), L * 0.96) / 2, c0 = mul(add(mB, mT), 0.5);
      const bM = add(c0, mul(nrm, -hgt / 2)), tM = add(c0, mul(nrm, hgt / 2));
      C.push(put([[iB, add(bM, mul(e, -L / 2))], [iB + 1, add(bM, mul(e, L / 2))], [iB + 2, add(tM, mul(e, l))], [iB + 3, add(tM, mul(e, -l))]]));
    }
    return nearest(P, C);
  }
  function fixRightTri(P) {
    const { sub, add, mul, dot, len } = V2; const C = [];
    for (let v = 0; v < 3; v++) for (const [a, b] of [[1, 2], [2, 1]]) {
      const V = P[v], A = P[(v + a) % 3], B = P[(v + b) % 3], u = sub(A, V), L = len(u) || 1; const nrm = [-u[1] / L, u[0] / L];
      const t = dot(sub(B, V), nrm); const Q = P.map((p) => p.slice()); Q[(v + b) % 3] = add(V, mul(nrm, t)); C.push(Q);
    }
    return nearest(P, C);
  }
  function regularNgon(P) {
    const n = P.length;
    const cx = P.reduce((a, p) => a + p[0], 0) / n, cy = P.reduce((a, p) => a + p[1], 0) / n;
    let area = 0; for (let i = 0; i < n; i++) { const a = P[i], b = P[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
    const dir = area >= 0 ? 1 : -1; const a0 = Math.atan2(P[0][1] - cy, P[0][0] - cx);
    const ext = (pts) => { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]); return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; };
    const U = P.map((_, k) => [Math.cos(a0 + (dir * 2 * Math.PI * k) / n), Math.sin(a0 + (dir * 2 * Math.PI * k) / n)]);
    const [W0, H0] = ext(P), [wu, hu] = ext(U);
    const r = Math.min(W0 / (wu || 1), H0 / (hu || 1)) || 1; // вписываем в меньшую сторону рамки
    return U.map(([ux, uy]) => [cx + r * ux, cy + r * uy]);
  }
  function regularFields(it) {
    const kind = regularKind(it); if (!kind) return undefined;
    const s = it.s || 1;
    const fit = (aspect) => {
      let w = it.w, h = it.h;
      if (w * aspect <= h) h = w * aspect; else w = h / aspect; // меньшая сторона остаётся
      if (Math.abs(w - it.w) < 0.5 && Math.abs(h - it.h) < 0.5) return null;
      return { x: it.x + ((it.w - w) / 2) * s, y: it.y + ((it.h - h) / 2) * s, w, h };
    };
    if (kind === 'circle') return fit(1);
    if (kind === 'solid') return it.m ? regularSolid(it) : fit(FIGS[it.kind]?.aspect || 1);
    if (it.type === 'fig') return fit(FIGS[it.kind].aspect);
    // многоугольник
    const P = it.pts.map(([x, y]) => [x, y]);
    let Q;
    if (kind === 'triangle' || kind === 'eqtriangle' || kind === 'inscribed' || kind === 'circumscribed') return triangleFix(it, kind === 'triangle' ? 'iso' : 'eq');
    else if (kind === 'rtriangle') Q = fixRightTri(P);
    else if (FIX_NAME[kind] && P.length === 4 && kind !== 'ngon') Q = fixQuad(P, kind);
    else Q = regularNgon(P);
    if (!Q || Q.every((q, k) => Math.hypot(q[0] - P[k][0], q[1] - P[k][1]) < 0.75)) return null;
    let x0 = Infinity, y0 = Infinity; for (const [x, y] of Q) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); }
    return { x: it.x + x0 * s, y: it.y + y0 * s, pts: Q.map(([x, y]) => [x - x0, y - y0]) };
  }
  // Зеркало слева направо: фигура остаётся на месте, меняется только сторона. null — отражать нечего (симметрична).
  // вырезы точного ластика отражаются вместе с фигурой
  const flipCuts = (it, f) => (it.cuts ? { cuts: it.cuts.map((c) => ({ r: c.r, p: c.p.map((v, i) => (i % 2 ? v : f(v))) })) } : {});
  function mirrorFields(it) {
    if (it.locked) return null;
    const flipX = (xs) => { const a = Math.min(...xs), b = Math.max(...xs); return (x) => a + b - x; };
    if (it.type === 'poly') {
      const f = flipX(it.pts.map((p) => p[0])); const Q = it.pts.map(([x, y]) => [f(x), y]);
      if (Q.every((q) => it.pts.some((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.75)) && !it.cuts) return null; // симметрична — отражать нечего
      return { pts: Q, ...flipCuts(it, f) };
    }
    if (it.type === 'line' || it.type === 'arrow') { const f = flipX([it.x1, it.x2]); return it.x1 === it.x2 ? null : { x1: f(it.x1), x2: f(it.x2), ...flipCuts(it, f) }; }
    if (it.type === 'fig' && !SOLID_KINDS.has(it.kind) && FIGS[it.kind]) {
      if (['square', 'rhombus', 'triangle', 'eqtriangle', 'pentagon', 'hexagon', 'inscribed', 'circumscribed', 'trapezoid', 'axes'].includes(it.kind)) return null;
      if (it.kind === 'cosine' && Number.isInteger(it.per || 2)) return null; // косинус из целых волн симметричен: отражать нечего
      return { flip: !it.flip, ...(it.rot ? { rot: -it.rot } : {}), ...flipCuts(it, (x) => it.w - x) };
    }
    return null;
  }
  // Один шаг кнопки: ×0,8 и ×1,25 — нажали «меньше», потом «больше», и размер вернулся точно.
  const SCALE_STEP_DOWN = 0.8, SCALE_STEP_UP = 1.25;
  function scalePlan() {
    const its = [...S.sel].map(id => items.get(id)).filter(i => i && !i.locked && i.page===S.page);
    if (!its.length) return;
    let gb = null;
    for (const it of its) {
      const w = geomWorldBox(it);
      gb = gb ? [Math.min(gb[0],w[0]),Math.min(gb[1],w[1]),Math.max(gb[2],w[2]),Math.max(gb[3],w[3])] : w;
    }
    // A dot has only one centre point. Its visible diameter is its size.
    const big = Math.max(gb[2]-gb[0],gb[3]-gb[1]) || its.reduce((n,it)=>Math.max(n,(it.size||1)*(it.s||1)),1);
    const below = !selBar.hidden && selBar.getBoundingClientRect().top > toScreen(0,(gb[1]+gb[3])/2)[1];
    const ov = { ids:new Set(its.map(i=>i.id)), ax:(gb[0]+gb[2])/2, ay:below?gb[3]:gb[1], k:1, dx:0, dy:0 };
    return {its,ov,big};
  }
  function scaleSel(k, plan = scalePlan()) {
    if (!plan || k === 1) return;
    const {its,ov,big} = plan;
    if (k < 1 && big*k < 6-1e-6) { toast('Меньше уже нельзя'); return; }
    if (k > 1 && big*k > 60000+1e-6) { toast('Больше уже нельзя'); return; }
    ov.k = k;
    if (!selBar.hidden) selBar._pin = { ids: [...S.sel].join(), v: [S.view.x,S.view.y,S.view.z].join(), left: selBar.style.left, top: selBar.style.top };
    act(() => {
      for (const it of its) {
        if (SCALE_BAKED.has(it.type)) { setFields(it.id, bakeShape(it,k,k,ov.ax,ov.ay)); continue; }
        const t = itemTransform(it,ov); setFields(it.id,{x:t.x,y:t.y,s:t.s});
      }
    });
    queueMicrotask(() => { selBar._sync?.(); placeSelBar(); });
  }
  // Preview like a corner drag. Only release changes the shared document,
  // so a long press adds one undo entry and no stream of saved intermediate sizes.
  let holdingScale = null;
  function bindScale(button, up) {
    button.classList.add('scale-btn');
    button.dataset.scale = up ? 'up' : 'down';
    button.setAttribute('aria-label',up ? 'Увеличить' : 'Уменьшить');
    button.oncontextmenu = e => e.preventDefault();
    button.onclick = e => {
      e.stopPropagation();
      if (!e.detail && !penTapNow && !holdingScale) scaleSel(up ? SCALE_STEP_UP : SCALE_STEP_DOWN);
    };
    button.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary || holdingScale || gesture || S.ov) return;
      const plan = scalePlan();
      if (!plan) return;
      const {its,ov,big} = plan;
      const id = e.pointerId, page = S.page, selected = [...S.sel].join();
      const valid = () => button.isConnected && !selBar.hidden && S.page === page &&
        selected === [...S.sel].join() && its.every(it=>items.get(it.id)===it);
      const controller = new AbortController();
      const opts = {capture:true,signal:controller.signal};
      const step = up ? SCALE_STEP_UP : SCALE_STEP_DOWN;
      let animation, last, timer;
      function finish(commit) {
        if (holdingScale !== cancel) return;
        holdingScale = null;
        clearTimeout(timer); cancelAnimationFrame(animation);
        controller.abort();
        if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
        const preview = S.ov === ov;
        if (preview) S.ov = null;
        if (commit && valid()) scaleSel(preview ? ov.k : step,plan);
        if (preview) invalidate();
      }
      const cancel = () => finish(false);
      holdingScale = cancel;
      const tick = now => {
        if (!valid() || (S.ov && S.ov !== ov)) return cancel();
        const dt = clamp(now-last,0,50); last = now;
        S.ov = ov;
        const max = big > 0 ? Math.max(1,60000/big) : 1;
        const min = big > 0 ? Math.min(1,6/big) : 1;
        ov.k = clamp(ov.k*Math.pow(step,dt/180),min,max);
        invalidate();
        if (ov.k !== (up ? max : min)) animation = requestAnimationFrame(tick);
      };
      button.setPointerCapture(id);
      timer = setTimeout(()=>{last=performance.now(); animation=requestAnimationFrame(tick);},260);
      button.addEventListener('pointerup',ev=>{
        if (ev.pointerId===id) finish(S.ov===ov || button.contains(document.elementFromPoint(ev.clientX,ev.clientY)));
      },opts);
      // Capture can be lost on the document itself if a peer deletes the
      // selection or replaces the toolbar during the hold.
      for (const type of ['pointercancel','lostpointercapture']) window.addEventListener(type,ev=>{if(ev.pointerId===id) cancel();},opts);
      window.addEventListener('pointerdown',cancel,opts);
      window.addEventListener('keydown',cancel,opts);
      window.addEventListener('blur',cancel,{signal:controller.signal});
      document.addEventListener('visibilitychange',cancel,opts);
    };
  }
  function mirrorSel() {
    const todo = [...S.sel].map((id) => items.get(id)).filter(Boolean).map((i) => [i, mirrorFields(i)]).filter(([, f]) => f);
    if (todo.length) act(() => { for (const [i, f] of todo) setFields(i.id, f); });
  }
  function makeRegularSel() {
    const its = [...S.sel].map((id) => items.get(id)).filter(Boolean);
    const todo = its.map((i) => [i, regularFields(i)]).filter(([, f]) => f);
    if (!todo.length) return;
    act(() => { for (const [i, f] of todo) setFields(i.id, f); });
  }
  // Удаление листа по Delete — с подтверждением
  async function confirmDeletePage(id) {
    const p = pages().find((x) => x.id === id); if (!p) return;
    const n = pageItems(id).length;
    const ok = await uiDialog({
      title: `Удалить «${p.name}»?`,
      text: n ? `Вместе с листом удалится всё, что на нём: ${n} ${plural(n, 'объект', 'объекта', 'объектов')}.` : 'Лист пустой.',
      ok: 'Да, удалить', cancel: 'Нет', danger: true, icon: 'trash',
    });
    if (!ok) return;
    doc.transact(() => {
      if (pages().length <= 1) { const m = new Y.Map(); m.set('name', 'Лист 1'); m.set('order', p.order + 1); yPages.set('p' + uid(), m); }
      for (const it of [...items.values()]) if (it.page === id) yItems.delete(it.id);
      yPages.delete(id);
    }, NOUNDO);
    pageListCache = null;
    if (S.page === id || !pages().some((x) => x.id === S.page)) setPage(pages()[0].id);
  }
  const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? b : c; };
  function selectionActions(its) {
    const A = [];
    const add = (ic, label, title, f, cls = '') => A.push({ ic, label, title, f, cls });
    const single = its.length === 1 ? its[0] : null;
    if (single && ['text', 'tex', 'graph', 'note'].includes(single.type)) add('pen', 'Изменить', 'Двойной щелчок или Enter', () => editItem(single));
    if (single && !single.locked && hasShape({ it: single, k: editKind(single) })) {
      const on = S.shapeEdit === single.id;
      add('shape', on ? 'Готово' : (single.type === 'line' || single.type === 'arrow' ? 'Тянуть концы' : 'Правка формы'), 'Двойной щелчок по фигуре', () => setShapeEdit(on ? null : single.id), on ? 'on' : '');
    }
    // «Правильная форма»: выровнять пропорции по меньшей стороне (центр остаётся на месте)
    {
      const fixable = its.filter((i) => regularFields(i));
      if (fixable.length) {
        const names = [...new Set(fixable.map((i) => FIX_NAME[regularKind(i)]))];
        add('regular', names.length === 1 ? 'Выровнять: ' + names[0] : 'Выровнять фигуры', 'Shift+R', makeRegularSel);
      }
    }
    // геометрия: виды треугольников
    if (single) {
      const it = single; const set = (f) => act(() => setFields(it.id, f));
      const keepBottom = (h) => ({ y: it.y + (it.h - h) * (it.s || 1), h });
      if (it.type === 'fig' && ['scalene', 'triangle', 'eqtriangle', 'rtriangle'].includes(it.kind)) {
        if (it.kind !== 'eqtriangle') add('fig:eqtriangle', 'Сделать равносторонним', 'Все стороны равны', () => set({ kind: 'eqtriangle', ...keepBottom(it.w * SQ3) }));
        if (it.kind !== 'triangle') add('fig:triangle', 'Сделать равнобедренным', 'Две боковые стороны равны', () => set({ kind: 'triangle' }));
        if (it.kind !== 'rtriangle') add('fig:rtriangle', 'Сделать прямоугольным', 'С прямым углом', () => set({ kind: 'rtriangle' }));
      }
      // волна: больше или меньше периодов, длина одной волны при этом не меняется — рамка растёт или сжимается вправо
      if (it.type === 'fig' && WAVE_KINDS.has(it.kind)) {
        const per = it.per || 2;
        const setPer = (q) => set({ per: q, w: Math.max(4, (it.w * q) / per), ...(it.cuts ? { cuts: null } : {}) });
        if (per < 8) add('waveMore', 'Ещё полволны', 'Длина волны та же, график становится длиннее', () => setPer(per + 0.5));
        if (per > 0.5) add('waveLess', 'Убрать полволны', 'Длина волны та же, график становится короче', () => setPer(per - 0.5));
      }
      if (it.type === 'poly' && it.closed && it.pts.length === 3) {
        add('fig:eqtriangle', 'Сделать равносторонним', 'Основание остаётся, вершина встаёт на нужную высоту', () => set(triangleFix(it, 'eq')));
        add('fig:triangle', 'Сделать равнобедренным', 'Вершина встаёт над серединой основания', () => set(triangleFix(it, 'iso')));
      }
    }
    add('trash', 'Удалить', 'Delete', deleteSelection, 'danger');
    add('copy', 'Дублировать', 'Ctrl+D', duplicate, 'duplicate-selection');
    // размер всего выделенного целиком: рисунки, надписи, формулы и фигуры уменьшаются вместе, пропорции сохраняются
    if (its.some((i) => !i.locked)) {
      add('minus', 'Уменьшить', 'Уменьшить выделенное целиком, пропорции сохраняются', () => scaleSel(SCALE_STEP_DOWN));
      add('plus', 'Увеличить', 'Увеличить выделенное целиком, пропорции сохраняются', () => scaleSel(SCALE_STEP_UP));
    }
    { // заливка полупрозрачным цветом линии: под ней видно и клетки, и надписи
      const fl = its.filter((i) => fillableItem(i) && !i.locked);
      if (fl.length) {
        const on = fl.every((i) => i.fill);
        // закрашено — кнопка открывает прозрачность и «Убрать заливку»; нет — сразу закрашивает
        if (on) add('fill', 'Заливка', 'Прозрачность заливки или убрать её', (e) => fillPop(e?.currentTarget, fl), 'on');
        else add('fill', 'Закрасить', 'Закрасить фигуру цветом её линии', () => act(() => { for (const i of fl) setFields(i.id, { fill: true }); }));
      }
    }
    const dashable = (i) => ['line', 'arrow', 'rect', 'ellipse', 'poly'].includes(i.type);
    if (its.some(dashable)) add('dash', its.filter(dashable).every((i) => i.dash) ? 'Сплошная линия' : 'Пунктир', 'Сплошная / пунктир', () => act(() => { const v = !its.filter(dashable).every((i) => i.dash); for (const i of its) if (dashable(i)) setFields(i.id, { dash: v }); }));
    if (its.some((i) => mirrorFields(i))) add('mirror', 'Отразить', 'Зеркально слева направо', mirrorSel);
    if (ACCOUNTS && !its.some((i) => i.type === 'shade')) add('eyeOff', 'Скрыть ответ', 'Закрыть выделенное шторкой', hideAnswer);
    add('lock', its.every((i) => i.locked) ? 'Открепить' : 'Закрепить', 'Закреплённое нельзя случайно сдвинуть, выделить рамкой или стереть — Shift+L', toggleLock);
    return A;
  }
  // окно заливки: прозрачность (ползунок, одним шагом отмены) и «Убрать заливку»
  function fillPop(anchor, fl) {
    const ids = fl.map((i) => i.id);
    // показываем именно прозрачность: 0% — сплошная заливка, 95% — едва заметная (внутри храним плотность fo)
    const get = () => Math.round((1 - (items.get(ids[0])?.fo ?? FILL_ALPHA)) * 100);
    const val = el('span', { class: 'sz-val' }, get() + '%');
    const range = el('input', { type: 'range', class: 'sz-range', min: 0, max: 95, step: 1, value: get() });
    let dragging = false;
    const begin = () => { if (dragging) return; dragging = true; undo.stopCapturing(); undo.captureTimeout = 1e9; };
    const finish = () => { if (!dragging) return; dragging = false; undo.captureTimeout = 0; undo.stopCapturing(); };
    range.addEventListener('pointerdown', begin);
    range.addEventListener('input', () => { begin(); const v = Math.round(100 - +range.value) / 100; act(() => { for (const id of ids) if (items.get(id)) setFields(id, { fo: v }); }); val.textContent = range.value + '%'; });
    // фокус не держим: Ctrl+Z и клавиши инструментов сразу работают на доске
    range.addEventListener('change', () => { finish(); range.blur(); }); range.addEventListener('pointerup', finish); range.addEventListener('blur', finish);
    const off = el('button', { class: 'btn fill-off', onclick: () => { finish(); act(() => { for (const id of ids) clearFill(items.get(id)); }); closePopovers(); } }, 'Убрать заливку');
    const body = el('div', { class: 'fill-pop' }, el('div', { class: 'mh' }, 'Прозрачность заливки'), el('div', { class: 'sz-row' }, range, val), off);
    if (anchor && anchor.isConnected) popover(anchor, body); else popoverAt((lastPtr?.sx ?? W / 2) + 8, (lastPtr?.sy ?? H / 2) + 8, body);
  }
  // толщина выделенного (как её показывает ползунок пера: у фигур хранится ×0,9)
  const SIZED_SHAPES = ['line', 'arrow', 'rect', 'ellipse', 'fig', 'poly'];
  function selSizeKind(its) {
    const sized = its.filter((i) => !i.locked && (i.type === 'text' || i.type === 'stroke' || SIZED_SHAPES.includes(i.type)));
    if (!sized.length) return null;
    // показываем настоящую толщину: у уменьшенного рисунка линии тоньше, и ползунок это видит
    const sc = (i) => i.s || 1;
    if (sized.every((i) => i.type === 'text')) return { k: 'text', v: Math.round((sized[0].fs || sz('text')) * sc(sized[0])) };
    const pen = sized.find((i) => i.type !== 'text' && !(i.type === 'stroke' && i.kind === 'hl'));
    if (pen) return { k: 'pen', v: Math.round((pen.type === 'stroke' && pen.kind !== 'dash' ? pen.size : pen.size / 0.9) * sc(pen) * 2) / 2 };
    const hl = sized.find((i) => i.type === 'stroke');
    return { k: 'hl', v: Math.round(hl.size * sc(hl) * 2) / 2 };
  }
  // ползунок с числом; live — менять выделенное прямо во время перетаскивания (одним шагом отмены)
  function sizeRow(k, get, set, live) {
    const c = SIZE_CFG[k];
    const val = el('span', { class: 'sz-val' });
    // положение ползунка 0…1000 ↔ значение по логарифму, с шагом инструмента
    const L0 = Math.log(c.min), L1 = Math.log(c.max);
    const toV = (p) => clamp(Math.round(Math.exp(L0 + (L1 - L0) * (p / 1000)) / c.step) * c.step, c.min, c.max);
    const toP = (v) => Math.round(((Math.log(clamp(v, c.min, c.max)) - L0) / (L1 - L0)) * 1000);
    const range = el('input', { type: 'range', class: 'sz-range', min: 0, max: 1000, step: 1, value: toP(get()) });
    const shown = () => toV(+range.value);
    const paint = () => { const v = get(); if (document.activeElement !== range || !dragging) range.value = toP(v); val.textContent = String(document.activeElement === range && dragging ? shown() : v).replace('.', ','); };
    let dragging = false;
    const begin = () => { if (dragging) return; dragging = true; undo.stopCapturing(); undo.captureTimeout = 1e9; };
    const finish = () => { if (!dragging) return; dragging = false; undo.captureTimeout = 0; undo.stopCapturing(); };
    range.addEventListener('pointerdown', begin);
    range.addEventListener('keydown', begin);
    range.addEventListener('input', () => { if (live) { begin(); set(shown()); } else set(shown(), false); val.textContent = String(shown()).replace('.', ','); });
    range.addEventListener('change', () => { if (!live) set(shown(), true); finish(); paint(); range.blur(); }); // фокус не держим — Ctrl+Z и клавиши инструментов работают сразу
    range.addEventListener('pointerup', finish);
    range.addEventListener('blur', finish);
    paint();
    return { el: el('div', { class: 'sz-row' }, range, val), paint, range };
  }
  const actIcon = (ic) => (ic.startsWith('fig:') ? figIcon(ic.slice(4)) : ICONS[ic] || '');
  const visibleSelection = () => pageItems().filter(it => S.sel.has(it.id) && !hiddenByShade(it) && !(it.type === 'shade' && it.open));
  function selectedPicture(selected = visibleSelection(), transparent = false, pad = 4) {
    if (!selected.length) { toast('Нет видимых объектов'); return; }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const it of selected) {
      if ((it.type === 'image' && !getImage(it.src)) || (it.type === 'tex' && !texImage(it.tex,it.color,it.fs).img)) {
        toast('Дождитесь загрузки изображения или формулы'); return;
      }
      const [x,y,r,b] = worldBox(it);
      left = Math.min(left,x); top = Math.min(top,y);
      right = Math.max(right,r); bottom = Math.max(bottom,b);
    }
    const w = right-left+2*pad, h = bottom-top+2*pad;
    if (!(w>0 && h>0 && Number.isFinite(w+h))) { toast('Нет видимой области'); return; }
    const scale = Math.min(4096 / Math.max(w,h), Math.max(2, S.view.z * DPR));
    const c = el('canvas', { width: Math.ceil(w*scale), height: Math.ceil(h*scale) });
    const cx = c.getContext('2d');
    if (!transparent) { cx.fillStyle = '#fff'; cx.fillRect(0,0,c.width,c.height); }
    cx.setTransform(scale,0,0,scale,(pad-left)*scale,(pad-top)*scale);
    for (const it of selected) drawItem(cx,it,null,scale);
    return c;
  }
  const CLIP_MARK = 'doska-items:';
  function serializeSelection(selection) {
    return CLIP_MARK + JSON.stringify(selection.map(it => {
      const {page,z,...obj} = clean(it);
      return obj;
    }));
  }
  function clipboardFormats(selection) {
    const data = serializeSelection(selection);
    const plain = selection.every(it=>it.type==='text') ? selection.map(it=>it.text).join('\n') : null;
    const span = document.createElement('span');
    span.dataset.lodl = data;
    span.textContent = plain || '\u200b';
    return {data, plain, html:span.outerHTML};
  }
  async function copyToClipboard() {
    const selection = visibleSelection();
    if (!selection.length) { toast('Нет видимых объектов'); return; }
    const {data,plain,html} = clipboardFormats(selection);
    try {
      const formats = {'text/html':new Blob([html], {type:'text/html'})};
      if (plain !== null) {
        formats['text/plain'] = new Blob([plain], {type:'text/plain'});
      } else {
        const preview = selectedPicture(selection, true);
        if (preview) formats['image/png'] = new Promise(resolve=>preview.toBlob(resolve,'image/png'));
      }
      await navigator.clipboard.write([new ClipboardItem(formats)]);
      toast('Выделение скопировано');
    } catch {
      try { await navigator.clipboard.writeText(plain ?? data); toast('Выделение скопировано'); }
      catch { toast('Не удалось скопировать. Нажмите ' + (isMac ? '⌘C' : 'Ctrl+C')); }
    }
  }
  function saveSelection() {
    const c = selectedPicture();
    if (c) c.toBlob(blob => {
      if (blob) download(blob, 'Lodl — выделение ' + stamp() + '.png');
      else toast('Не удалось создать картинку');
    },'image/png');
  }
  function selectionMore(e) {
    const anchor = e.currentTarget;
    if (document.querySelector('.selection-more')) { closePopovers(); return; }
    const action = (ic, label, f) => el('button', { class: 'mi', onclick: () => {
      closePopovers();
      if (!S.sel.size) return;
      f();
    } }, el('span', { class: 'mi-l' }, icon(ic), label));
    const p = popover(anchor, [
      action('clipboard', 'Копировать', copyToClipboard),
      action('savePng', 'Сохранить PNG', saveSelection),
    ], 'right');
    p.classList.add('selection-more');
    p.place();
    if (!e.detail) p.querySelector('button').focus();
  }
  function updateSelBar() {
    const its = [...S.sel].map((id) => items.get(id)).filter(Boolean);
    if (!its.length || editorOpen) {
      if (document.querySelector('.selection-more')) closePopovers();
      selBar.hidden = true; selBar.dataset.key = ''; return;
    }
    const key = (S.shapeEdit || '') + its.map((i) => `${i.id}${i.locked}${i.lockEdit || ''}${i.fill}${i.dash}${i.kind}${i.flip}${i.w}${i.h}${i.type === 'poly' && Array.isArray(i.pts) ? i.pts.map((q) => (+q[0]).toFixed(1) + ',' + (+q[1]).toFixed(1)).join(';') : i.pts ? i.pts.length : ''}`).join('|');
    if ((selBar.dataset.key === key || selBar._dragging) && !selBar.hidden) { selBar._sync?.(); placeSelBar(); return; } // ничего не поменялось — не трогаем (не мигает)
    if (document.querySelector('.selection-more')) closePopovers();
    selBar.dataset.key = key; selBar.innerHTML = '';
    selBar._sync = null;
    const sk = selSizeKind(its);
    if (sk) {
      const cfg = SIZE_CFG[sk.k];
      const cur = () => selSizeKind([...S.sel].map((id) => items.get(id)).filter(Boolean))?.v ?? sk.v;
      const row = sizeRow(sk.k, cur, (v) => setSize(sk.k, v, true, true), true);
      // «по умолчанию» — как у ручки (у текста — как у инструмента «Текст»)
      const def = el('button', { class: 'ibtn sq', title: sk.k === 'text' ? 'Размер по умолчанию' : 'Толщина по умолчанию — как у ручки', onclick: (e) => { e.stopPropagation(); setSize(sk.k, sz(sk.k), true, true); } }, el('span', { class: 'ic', html: ICONS.reset }));
      selBar.append(el('div', { class: 'isize', title: cfg.name }, el('span', { class: 'ic', html: ICONS[sk.k === 'text' ? 'text' : 'sizeLine'] }), row.el), def);
      selBar._sync = () => { row.paint(); def.disabled = Math.abs(cur() - sz(sk.k)) < 1e-6; };
      selBar._sync();
      selBar.append(el('div', { class: 'isep' }));
    }
    const acts = selectionActions(its);
    acts.forEach((a, i) => {
      const btn = el('button', { class: 'ibtn sq ' + a.cls, title: a.label + ((a.title || '').match(/(Ctrl\S*|Shift\+\S+|Delete)$/) ? ' (' + a.title.match(/(Ctrl\S*|Shift\+\S+|Delete)$/)[1] + ')' : '') }, el('span', { class: 'ic', html: actIcon(a.ic) }));
      if (a.ic === 'plus' || a.ic === 'minus') bindScale(btn,a.ic==='plus');
      else btn.onclick = e => { e.stopPropagation(); a.f(e); };
      selBar.append(btn);
    });
    selBar.append(el('button', { class: 'ibtn sq selection-details', title: 'Подробнее', 'aria-label': 'Подробнее', onclick: selectionMore }, icon('more')));
    selBar.hidden = false;
    placeSelBar();
  }
  // Панель — над выделенным, по центру; нет места сверху — под ним. Пока двигаешь или тянешь — спрятана.
  function placeSelBar() {
    if (selBar.hidden || holdingScale) return;
    const ov = S.ov;
    const busy = (ov && (ov.dx || ov.dy || (ov.k ?? 1) !== 1 || (ov.kx ?? 1) !== 1 || (ov.ky ?? 1) !== 1)) || (gesture && gesture.drawScreen);
    // после кнопок «Уменьшить» / «Увеличить» панель стоит, где стояла: иначе она перепрыгнет вниз или вверх и кнопка уйдёт из-под пальца
    const pin = selBar._pin;
    if (pin && !busy && pin.ids === [...S.sel].join() && pin.v === `${S.view.x},${S.view.y},${S.view.z}`) { selBar.style.left = pin.left; selBar.style.top = pin.top; selBar.classList.remove('away'); return; }
    selBar._pin = null;
    const bb = !busy && selectionBox();
    if (!bb) { selBar.classList.add('away'); return; }
    const [x0, y0] = toScreen(bb[0], bb[1]), [x1, y1] = toScreen(bb[2], bb[3]);
    // выделенное целиком за краем экрана — панель прячется, а не торчит краешком
    if (x1 < 0 || x0 > W || y1 < 0 || y0 > H) { selBar.classList.add('away'); return; }
    const w = selBar.offsetWidth, h = selBar.offsetHeight;
    const pos = prefs.barPos || 'top', tbr = toolbar.getBoundingClientRect();
    const topLimit = pos === 'top' ? tbr.bottom + 8 : 62;
    const bottomLimit = pos === 'bottom' ? tbr.top - 8 : H - 8;
    const rightLimit = pos === 'right' ? tbr.left - 8 : W - 8;
    const leftLimit = pos === 'left' ? tbr.right + 8 : 8;
    const es = !shapeSel() && editSel(); const gapT = es ? 42 : 18, gapB = es && es.k === 'solid' ? 64 : es ? 42 : 18; // стрелки поворота у углов, у стереометрии снизу — вращение
    // панель привязана к фигуре: двигаешь доску — она едет вместе с фигурой и уходит за край вместе с ней
    let top = y0 - h - gapT;
    if (top < topLimit) {
      if (y1 + gapB + h <= bottomLimit) top = y1 + gapB; // сверху места нет — под фигурой
      else if (y0 < topLimit && y1 > bottomLimit) top = topLimit; // фигура больше экрана — у верхнего края видимой части
    }
    if (y1 > topLimit && y0 < bottomLimit) top = clamp(top, topLimit, Math.max(topLimit, bottomLimit - h));
    // по центру над фигурой; к краю экрана прижимаем, только если фигура шире панели и видна частично
    let left = (x0 + x1) / 2 - w / 2;
    const lo = Math.max(leftLimit, x0), hi = Math.min(rightLimit, x1) - w;
    if (lo <= hi) left = clamp(left, lo, hi);
    // фигура на экране — панель тоже целиком на экране; уходит за край только вместе с фигурой
    else if (x1 > leftLimit && x0 < rightLimit) left = clamp(left, leftLimit, Math.max(leftLimit, rightLimit - w));
    // On a phone the two side columns can cover the first and last actions
    // when the selected worksheet fills the screen.
    if (document.body.classList.contains('side-columns')) {
      for (const bar of [topLeft,topRight]) {
        const r = bar.getBoundingClientRect();
        if (left < r.right+6 && left+w > r.left-6 && top < r.bottom+8 && r.bottom+8+h <= bottomLimit)
          top = r.bottom+8;
      }
    }
    selBar.style.left = Math.round(left) + 'px';
    selBar.style.top = Math.round(top) + 'px';
    selBar.classList.remove('away');
  }
  // Быстрое меню у курсора: инструменты по кругу, последние цвета внутри
  let radialEl = null;
  function closeRadial() { if (radialEl) { radialEl.remove(); radialEl = null; } }
  function radialMenu(sx, sy) {
    closePopovers(); closeRadial();
    const R = 74, cx = clamp(sx, R + 30, W - R - 30), cy = clamp(sy, R + 30, H - R - 30);
    const shapeTool = (prefs.last_shapes && toolDef(prefs.last_shapes)) ? prefs.last_shapes : 'line';
    const ring = [
      ['select', 'Выделение'], ['pen', 'Перо'], ['dpen', 'Пунктир'], ['hl', 'Маркер'],
      ['eraser', 'Ластик'], [shapeTool, toolDef(shapeTool)?.name || 'Фигуры'], ['text', 'Текст'], ['hand', 'Рука'],
    ];
    const wrap = el('div', { class: 'radial', style: `left:${cx}px;top:${cy}px` });
    wrap.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (e.target === wrap) closeRadial(); });
    wrap.addEventListener('contextmenu', (e) => { e.preventDefault(); closeRadial(); });
    ring.forEach(([t, name], i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / ring.length;
      wrap.append(el('button', {
        class: 'rbtn' + (S.tool === t ? ' on' : ''), title: name,
        style: `transform: translate(${(R * Math.cos(a)).toFixed(1)}px, ${(R * Math.sin(a)).toFixed(1)}px)`,
        onclick: () => { closeRadial(); setTool(t, { noToggle: true }); },
      }, el('span', { class: 'ic', html: iconHtml(t) })));
    });
    const cur = currentColor();
    (prefs.recentColors || []).slice(0, 4).forEach((c, i) => {
      const a = -Math.PI / 4 + (i * Math.PI) / 2;
      wrap.append(el('button', {
        class: 'rcol' + (c === cur ? ' on' : ''), style: `--c:${c};transform: translate(${(30 * Math.cos(a)).toFixed(1)}px, ${(30 * Math.sin(a)).toFixed(1)}px)`,
        onclick: () => { closeRadial(); if (!['pen', 'dpen', 'hl'].includes(S.tool) && !S.sel.size) setTool('pen', { noToggle: true }); setColor(c); },
      }));
    });
    wrap.append(el('button', { class: 'rmore', title: 'Ещё', onclick: () => { closeRadial(); canvasMenu(sx, sy, true); } }, '···'));
    document.body.append(wrap); radialEl = wrap;
  }
  window.addEventListener('keydown', (e) => { if (radialEl && e.key === 'Escape') closeRadial(); }, true);

  // правая кнопка мыши по доске — те же действия рядом с курсором
  function canvasMenu(sx, sy, boardOnly = false) {
    const [wx, wy] = toWorld(sx, sy);
    const hit = boardOnly ? null : topHit(wx, wy, 7, true);
    const row = (ic, label, f, cls = '', hint) => el('button', { class: 'mi ' + cls, onclick: () => { closePopovers(); f(); } }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: actIcon(ic) }), label), hint ? el('span', { class: 'hint' }, hint) : null);
    const quickTools = row('pen', 'Быстрые инструменты', () => radialMenu(sx, sy));
    const insertFile = row('image', 'Вставить изображение или PDF…', () => pickFile([wx, wy]));
    const paste = row('clipboard', 'Вставить', () => pasteAt([wx,wy]), 'paste-here', isMac ? '⌘V' : 'Ctrl+V');
    paste.pastePoint = {at:[wx,wy],page:S.page};
    if (hit) {
      if (!S.sel.has(hit.id)) S.sel = new Set([hit.id]);
      if (S.tool !== 'select') setTool('select', { noToggle: true });
      invalidate();
      const its = [...S.sel].map((id) => items.get(id)).filter(Boolean);
      const copy = row('clipboard', 'Копировать', copyToClipboard, 'copy-selection', isMac ? '⌘C' : 'Ctrl+C');
      const actions = [copy, paste, insertFile, ...selectionActions(its).map((a) => row(a.ic, a.label, a.f, a.cls))];
      actions.splice(Math.floor(actions.length / 2), 0, quickTools);
      popoverAt(sx, sy, [el('div', { class: 'mh' }, its.length === 1 ? itemName(its[0]) : `Выделено: ${its.length}`), ...actions], quickTools);
    } else {
      popoverAt(sx, sy, [
        el('div', { class: 'mh' }, 'Доска'),
        row('select', 'Выделить всё на листе', () => { setTool('select', { noToggle: true }); S.sel = new Set(pageItems().filter((i) => !i.locked && !hiddenByShade(i)).map((i) => i.id)); invalidate(); }, '', 'Ctrl+A'),
        paste, insertFile,
        row('tex', 'Формулу сюда', () => openTexEditor(null, wx, wy), '', 'F'),
        quickTools,
        row('graph', 'График сюда', () => openGraphEditor(null, wx, wy), '', 'G'),
        row('full', 'Показать всё', fitContent, '', 'Shift+1'),
        row('plus', 'Новый лист', () => addPage(), '', 'Shift+N'),
      ], quickTools);
    }
  }
  function deleteSelection() { if (!S.sel.size) return; act(() => { for (const id of S.sel) yItems.delete(id); }); S.sel.clear(); invalidate(); }
  function duplicate() {
    if (!S.sel.size) return;
    let ids = [], z = zTop(S.page);
    const list = [...S.sel].map((id) => items.get(id)).filter(Boolean).sort((a, b) => a.z - b.z);
    act(() => { ids = cloneItems(list, (it) => ({ x: it.x + 24, y: it.y + 24, z: z++, locked: false })); });
    S.sel = new Set(ids); invalidate();
  }
  function reorder(dir) {
    const a = pageItems(); if (!a.length) return;
    const sel = a.filter((i) => S.sel.has(i.id));
    act(() => {
      if (dir > 0) { let z = a[a.length - 1].z + 1; for (const i of sel) setFields(i.id, { z: z++ }); }
      else { let z = a[0].z - sel.length; for (const i of sel) setFields(i.id, { z: z++ }); }
    });
  }
  function toggleLock() {
    const its = [...S.sel].map((id) => items.get(id)).filter(Boolean); if (!its.length) return;
    const v = !its.every((i) => i.locked);
    act(() => { for (const i of its) setFields(i.id, { locked: v }); });
    if (v) S.sel.clear();
    invalidate(); selBar.dataset.key = '';
  }
  function setColor(c) {
    clearingFill = false;
    const filled = freshFill();
    if (filled) paintFill(filled,c);
    const jd = justDrawnItem();
    if (S.sel.size || jd) {
      act(() => {
        for (const id of S.sel) { const it = items.get(id); if (it && it.type !== 'image') setFields(id, it.type === 'note' ? { bg: noteBg(c) } : it.type === 'graph' && it.gv === 2 ? { color: c, cols: [c, ...(it.cols || []).slice(1)] } : { color: c }); }
        if (jd && !S.sel.has(jd.id) && jd.color !== c) setFields(jd.id, { color: c });
      });
    }
    if (S.tool === 'hl') prefs.hlColor = c; else if (shapeCtx()) prefs.shapeColor = c; else prefs.penColor = c;
    prefs.recentColors = [c, ...(prefs.recentColors || []).filter((x) => x !== c)].slice(0, 4);
    savePrefs(); renderToolbar(); updateCursor();
  }
  const noteBg = (c) => ({ '#1e1e1e': '#e9ecef', '#1971c2': '#d0ebff', '#e03131': '#ffe3e3', '#2f9e44': '#d3f9d8', '#f08c00': '#ffe8cc', '#9c36b5': '#f3d9fa', '#fab005': '#fff3bf', '#ffffff': '#ffffff' }[c] || '#fff3bf');

  // ---------- инструменты и клавиши ----------
  function setTool(t, opts = {}) {
    if (t !== 'bucket') clearingFill = false;
    if (t !== S.tool) lastFill = null;
    if (t === 'bucket' && S.tool !== t) prefs.penColor = currentColor();
    if (t === 'image') { pickFile(null); return; }
    if (t === 'laser' && S.tool === 'laser' && !opts.noToggle) t = laserReturnTool;
    if (t === 'laser' && S.tool !== 'laser') {
      if (gesture?.sid) finishGesture();
      laserReturnTool = S.tool;
    } else if (t !== 'laser') hideLaser();
    // ластик только стирает тем, что проводишь по доске; выделенное при выборе ластика не трогаем
    if (t === 'eraser' && S.sel.size) { S.sel = new Set(); invalidate(); }
    if (S.tool === t && !opts.noToggle && !(t === 'select' && S.autoBack)) { // V при автовыделении — просто остаёмся в выделении
      if (t === 'eraser') { prefs.eraserPrecise = !prefs.eraserPrecise; savePrefs(); }
    }
    if (poly) finishPoly(false);
    if (S.justDrawn && t !== S.justDrawn.tool) dropJustDrawn(); // другой инструмент — это уже другое действие
    S.tool = t; S.autoBack = null; closeEditors(true);
    if (t === 'laser' && hover && !S.space && !gesture) showLaser(hover.sx, hover.sy);
    if (INK_TOOLS.has(t) && prefs.lastInk !== t) { prefs.lastInk = t; savePrefs(); }
    for (const [gn, g] of Object.entries(GROUPS)) if (g.tools.includes(t)) { prefs['last_' + gn] = t; savePrefs(); }
    if (t !== 'select') { S.sel.clear(); }
    renderToolbar(); updateCursor(); invalidate();
  }
  function updateCursor() {
    const c = INK_TOOLS.has(S.tool) ? penCursor(S.tool === 'hl' ? 'hl' : S.tool === 'dpen' ? 'dash' : 'pen', currentColor())
      : S.tool === 'eraser' ? (bigEraser() ? 'none' : eraserCursor(eraserRadius() * 2, prefs.eraserPrecise))
      : S.tool === 'select' ? selectCursor() : { hand: 'grab', text: 'text', laser: 'none' }[S.tool] || 'crosshair';
    cvOver.style.cursor = S.space ? 'grab' : c;
    if (S.tool === 'eraser') invalidate(false); // большой ластик рисуется на доске — меняем его размер сразу
  }
  const sizeKey = () => (S.tool === 'hl' ? 'hl' : S.tool === 'eraser' ? 'eraser' : S.tool === 'text' || S.tool === 'tex' ? 'text' : GROUPS.shapes.tools.includes(S.tool) ? 'shape' : 'pen');
  // [ и ] — к соседнему готовому значению
  function sizeStep(d) {
    const k = sizeKey(); const P = SIZE_CFG[k].presets; const v = sz(k);
    const next = d > 0 ? P.find((x) => x > v + 1e-6) ?? P[P.length - 1] : [...P].reverse().find((x) => x < v - 1e-6) ?? P[0];
    setSize(k, next, true);
  }
  // Новая толщина — для следующих линий и для выделенного (как с цветом)
  // onlySel — из панели выделения: меняем только выделенное, перо остаётся прежним
  function setSize(k, v, applyToSel, onlySel = false) {
    const c = SIZE_CFG[k]; v = clamp(Math.round(v / c.step) * c.step, c.min, c.max);
    if (!onlySel) { if (k === 'shape') prefs.shapeSize = v; else prefs.size[k] = v; savePrefs(); updateCursor(); }
    // поменяли толщину выделенных фигур — следующая фигура будет такой же
    else if (applyToSel && k === 'pen' && [...S.sel].some((id) => SIZED_SHAPES.includes(items.get(id)?.type))) { prefs.shapeSize = v; savePrefs(); }
    queueMicrotask(() => { sizePaint?.(); selBar._sync?.(); });
    const jd = k === 'shape' && !onlySel ? justDrawnItem() : null;
    if (jd && !S.sel.has(jd.id) && SIZED_SHAPES.includes(jd.type) && Math.abs((jd.size ?? -1) - v * 0.9) > 1e-9) act(() => setFields(jd.id, { size: v * 0.9 }));
    if (applyToSel && S.sel.size && k !== 'eraser') {
      act(() => {
        for (const id of S.sel) {
          const it = items.get(id); if (!it || it.locked) continue;
          const put = (f, x) => { if (Math.abs((it[f] ?? -1) - x) > 1e-9) setFields(id, { [f]: x }); }; // без пустых шагов отмены
          const q = it.s || 1; // уменьшенный или увеличенный рисунок: толщина на экране = записанная × масштаб
          if (k === 'text' && it.type === 'text') put('fs', v / q);
          else if (k === 'hl' && it.type === 'stroke' && it.kind === 'hl') put('size', v / q);
          else if (k === 'pen' && it.type === 'stroke' && it.kind !== 'hl') put('size', (it.kind === 'dash' ? v * 0.9 : v) / q);
          else if ((k === 'pen' || k === 'shape') && SIZED_SHAPES.includes(it.type)) put('size', v * 0.9);
        }
      });
    }
  }
  // Толщина фигур прямо в меню фигур: ползунок с шагом 0,5. Каждый новый выбор фигуры начинается с толщины ручки.
  // Толщина фигур своя: остаётся последней выбранной (ручка на неё не влияет). Образцы показывают, какой будет линия.
  function shapeSizeRow() {
    const toShape = () => { if (!GROUPS.shapes.tools.includes(S.tool)) { const l = prefs.last_shapes; setTool(l && GROUPS.shapes.tools.includes(l) ? l : 'line', { noToggle: true }); } };
    const row = sizeRow('shape', () => sz('shape'), (v, final) => { toShape(); setSize('shape', v, false); paint(); }, false);
    const chips = el('div', { class: 'sz-chips sh-chips' });
    for (const v of SIZE_CFG.shape.presets) chips.append(el('button', { class: 'sz-chip sh-chip', 'data-v': v, title: 'Толщина ' + String(v).replace('.', ','), onclick: () => { toShape(); setSize('shape', v, false); paint(); } },
      el('span', { class: 'sz-line', style: `height:${clamp(v * 0.9 * 1.1, 1, 13)}px` }), el('span', { class: 'sz-n' }, String(v).replace('.', ','))));
    const same = el('button', { class: 'btn small sh-same', title: 'Сделать толщину фигур такой же, как у ручки', onclick: () => { toShape(); setSize('shape', prefs.size.pen, false); paint(); } }, 'Как у ручки');
    const paint = () => { row.paint(); const v = sz('shape'); for (const c of chips.children) c.classList.toggle('on', Math.abs(+c.dataset.v - v) < 1e-6); same.disabled = Math.abs(prefs.size.pen - v) < 1e-6; };
    const wrap = el('div', { class: 'shape-size', title: 'Толщина фигур' },
      el('div', { class: 'sh-top' }, el('span', { class: 'ic', html: ICONS.sizeLine }), row.el, same), chips);
    sizePaint = paint; paint();
    return wrap;
  }
  // Толщина выпадает у своего инструмента: перо, пунктир, маркер, ластик, текст
  const SIZE_OF = { pen: 'pen', dpen: 'pen', hl: 'hl', eraser: 'eraser', text: 'text' };
  let sizePaint = null;
  const dotPx = (k, v) => clamp(k === 'text' ? v * 0.35 : k === 'eraser' ? v * 0.3 : v * (k === 'hl' ? 0.55 : 1.4), 2, 20);
  function openSizePop(tool, anchor) {
    if (tool === 'bucket') return bucketOptions(anchor);
    const k = SIZE_OF[tool]; const c = SIZE_CFG[k];
    let gp = null;
    const pick = () => { if (S.tool !== tool && !(S.sel.size && S.tool === 'select')) { setTool(tool, { noToggle: true }); groupPop = gp; } };
    const row = sizeRow(k, () => sz(k), (v, final) => { setSize(k, v, final); if (final) pick(); }, false);
    const chips = el('div', { class: 'sz-chips' });
    for (const v of c.presets) {
      const d = dotPx(k, v);
      chips.append(el('button', { class: 'sz-chip', 'data-v': v, onclick: () => { setSize(k, v, true); pick(); } },
        k === 'text' ? el('span', { class: 'sz-a', style: `font-size:${clamp(v * 0.5, 9, 26)}px` }, 'A')
          : el('span', { class: 'sz-dot' + (k === 'eraser' ? ' er' : ''), style: `width:${d}px;height:${d}px;${k === 'hl' ? 'opacity:.6;' : ''}${tool === 'dpen' ? 'border-radius:1px;' : ''}` }),
        el('span', { class: 'sz-n' }, String(v).replace('.', ','))));
    }
    const content = [row.el, chips];
    // цвет — сразу здесь, чтобы не тянуться к панели (у ластика цвета нет)
    let cols = null;
    if (tool !== 'eraser') {
      cols = el('div', { class: 'sz-colors' }, paletteFor(tool).map((c, i) => el('button', { class: 'cbtn', 'data-c': c, title: COLOR_NAMES[i], style: `--c:${c}`,
        onclick: () => { pick(); setColor(c); groupPop = gp; paintAll(); } })));
      content.push(cols);
    }
    let modes = null;
    if (tool === 'eraser') {
      const mode = (precise, ic, label, title) => el('button', { class: 'sz-mode', 'data-p': precise ? 1 : 0, title, onclick: () => { prefs.eraserPrecise = precise; savePrefs(); pick(); renderToolbar(); groupPop = gp; updateCursor(); paintAll(); } },
        el('span', { class: 'ic', html: ICONS[ic] }), label);
      modes = el('div', { class: 'sz-modes' }, mode(false, 'eraser', 'Целиком', 'Стирает линию целиком — E'), mode(true, 'eraserPrecise', 'Точно', 'Стирает только то, чего касается — E'));
      content.unshift(modes);
    }
    const paintAll = () => {
      row.paint(); const v = sz(k);
      for (const ch of chips.children) ch.classList.toggle('on', Math.abs(+ch.dataset.v - v) < 1e-6);
      if (modes) for (const b of modes.children) b.classList.toggle('on', !!+b.dataset.p === !!prefs.eraserPrecise);
      if (cols) { const cc = tool === 'hl' ? (prefs.hlColor || currentColor()) : (prefs.penColor || currentColor()); for (const b of cols.children) b.classList.toggle('on', b.dataset.c === cc); }
    };
    const pop = popover(anchor, content);
    pop.classList.add('sz-pop');
    gp = hoverPop(pop, anchor, 'size:' + tool);
    sizePaint = () => { if (document.body.contains(pop)) paintAll(); else sizePaint = null; };
    paintAll();
  }
  function doUndo() { dropJustDrawn(); const d = closeEditors(true); undoPages.clear(); if (d !== 'discarded') undo.undo(); afterUndo(); } // пустой новый график убрали при закрытии — это и есть отмена
  function doRedo() { dropJustDrawn(); const d = closeEditors(true); undoPages.clear(); if (d !== 'discarded') undo.redo(); afterUndo(); }
  function afterUndo() {
    if (undoPages.size && !undoPages.has(S.page)) { const p = [...undoPages][0]; if (yPages.has(p)) { setPage(p); } }
  }

  const keyTool = {}; for (const t of TOOLS) if (t.key) keyTool[t.key.toLowerCase()] = t.id;
  Object.assign(keyTool, { b: 'pen' });
  const RU = { 'м': 'v', 'р': 'h', 'з': 'p', 'и': 'b', 'ь': 'm', 'у': 'e', 'д': 'l', 'ф': 'a', 'к': 'r', 'щ': 'o', 'с': 'c', 'е': 't', 'а': 'f', 'п': 'g', 'т': 'n', 'ш': 'i', 'л': 'k', 'я': 'z', 'н': 'y', 'в': 'd', 'ы': 's', 'х': '[', 'ъ': ']' };
  window.addEventListener('keydown', (e) => {
    // защита от ухода со страницы
    if ((e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) || e.key === 'BrowserBack' || e.key === 'BrowserForward') { e.preventDefault(); return; }
    const tgt = e.target;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
    // пока открыто окно, клавиши доски не работают: окно закрывается Escape, а не исчезает доска под ним
    if (document.querySelector('.modal, .am-back:not(.out), .hp')) return;
    if (e.key === 'Escape' && document.querySelector('.selection-more')) {
      closePopovers(); selBar.querySelector('.selection-details')?.focus(); return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    // e.code не зависит от раскладки: русская раскладка тоже работает
    let k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (RU[k]) k = RU[k];
    if (e.code && /^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
    if (e.code === 'BracketLeft') k = '['; if (e.code === 'BracketRight') k = ']';
    if (e.code && /^Digit\d$/.test(e.code)) k = e.code.slice(5);

    if (e.key === ' ' || e.code === 'Space') { if (!S.space) { hideLaser(); S.space = true; updateCursor(); } e.preventDefault(); return; }
    if (ctrl) {
      // Ctrl +, Ctrl −, Ctrl 0 — масштаб доски (а не всей страницы браузера)
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') { e.preventDefault(); zoomStep(1); return; }
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') { e.preventDefault(); zoomStep(-1); return; }
      if (e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); zoomAt(W / 2, H / 2, 1 / S.view.z); return; }
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); doRedo(); }
      else if (k === 'a') { e.preventDefault(); if (S.tool !== 'select') setTool('select', { noToggle: true }); S.sel = new Set(pageItems().filter((i) => !i.locked && !hiddenByShade(i)).map((i) => i.id)); invalidate(false); }
      else if (k === 'd') { e.preventDefault(); duplicate(); }
      else if (k === 's') { e.preventDefault(); exportLesson(); }
      else if (k === 'o') { e.preventDefault(); importLesson(); }
      else if (k === ']') { e.preventDefault(); reorder(1); }
      else if (k === '[') { e.preventDefault(); reorder(-1); }
      else if (k === '=' || k === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); zoomAt(W / 2, H / 2, 1.25); }
      else if (k === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); zoomAt(W / 2, H / 2, 0.8); }
      else if (k === '0') { e.preventDefault(); zoomAt(W / 2, H / 2, 1 / S.view.z); }
      return;
    }
    if (e.altKey) { if (e.key === 'Alt') e.preventDefault(); return; }
    if (poly && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); if (e.key === 'Enter') finishPoly(false); else { poly = null; invalidate(false); } return; }
    if (e.key === 'Escape') { if (gesture) { gesture.cancel?.(); gesture = null; } closePopovers(); dropJustDrawn(); if (shapeSel()) { setShapeEdit(null); return; } S.sel.clear(); invalidate(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (S.sel.size) deleteSelection();
      else if (e.key === 'Delete') confirmDeletePage(S.page);
      return;
    }
    if (e.key === 'Enter' && S.sel.size === 1) { e.preventDefault(); editItem(items.get([...S.sel][0])); return; }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault(); const ps = pages(); const i = ps.findIndex((p) => p.id === S.page);
      const j = i + (e.key === 'PageDown' ? 1 : -1); if (ps[j]) setPage(ps[j].id); else if (e.key === 'PageDown') addPage();
      return;
    }
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const d = e.shiftKey ? GRID : 2; const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
      if (S.sel.size) act(() => { for (const id of S.sel) { const it = items.get(id); if (it) setFields(id, { x: it.x + dx, y: it.y + dy }); } });
      else { S.view.x -= dx * 20; S.view.y -= dy * 20; viewChanged(); }
      return;
    }
    if (e.key === '?' || e.key === 'F1' || (e.shiftKey && e.code === 'Slash')) { e.preventDefault(); showHelp(); return; }
    if (e.shiftKey) {
      if (k === 'l') { toggleLock(); return; }
      if (k === 'r') { makeRegularSel(); return; }
      if (k === 'f') { toggleFollow(); return; }
      if (k === 's') { summon(); return; }
      if (k === 'n') { addPage(); return; }
      if (k === '1') { fitContent(); return; }
      return;
    }
    if (/^[1-8]$/.test(k)) { setColor(paletteFor(S.tool)[+k - 1]); return; }
    if (k === '[') { sizeStep(-1); return; }
    if (k === ']') { sizeStep(1); return; }
    if (k === 'x') { /* резерв */ return; }
    if (keyTool[k]) {
      e.preventDefault();
      if (e.repeat) return;
      let t = keyTool[k];
      if (t === 'line' && S.tool === 'line') t = 'dline'; // L, L — пунктирная
      // Короткое нажатие — инструмент остаётся. Зажала и поработала — после отпускания вернётся прежний.
      if (SPRING_TOOLS.has(t) && !spring) spring = { code: e.code, prev: S.tool, used: false, laserStart: t === 'laser' && S.tool !== 'laser' ? performance.now() : null };
      setTool(t);
    }
  });
  const SPRING_TOOLS = new Set(['select', 'hand', 'pen', 'dpen', 'hl', 'eraser', 'laser', 'line', 'dline', 'arrow', 'darrow', 'arrow2', 'arrowin', 'rect', 'ellipse', 'circle']);
  let spring = null;
  function releaseSpring() {
    const sp = spring; spring = null;
    if (!sp || (!sp.used && !(sp.laserStart != null && S.tool === 'laser' && performance.now() - sp.laserStart >= 220))) return;
    const back = () => { if (S.tool !== sp.prev) setTool(sp.prev, { noToggle: true, keepSel: true }); };
    if (gesture) { const g = gesture; const end = g.end; g.end = (ev) => { end.call(g, ev); back(); }; } else back();
  }
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.code === 'Space') { S.space = false; updateCursor(); if (S.tool === 'laser' && hover && !gesture) showLaser(hover.sx, hover.sy); }
    if (spring && e.code === spring.code) releaseSpring();
  });
  window.addEventListener('blur', () => { S.space = false; updateCursor(); releaseSpring(); });
  // боковые кнопки мыши и жест «назад»
  for (const t of ['mouseup', 'mousedown', 'pointerup', 'pointerdown', 'auxclick']) window.addEventListener(t, (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); }, { passive: false });
  history.pushState({ doska: 1 }, '', location.href);
  window.addEventListener('popstate', () => { history.pushState({ doska: 1 }, '', location.href); });
  window.addEventListener('gesturestart', (e) => e.preventDefault());

  // ---------- буфер обмена, перетаскивание ----------
  for (const event of ['copy','cut']) window.addEventListener(event, e => {
    if (isTyping(e) || !S.sel.size || !e.clipboardData) return;
    const selection = visibleSelection();
    if (!selection.length) return;
    const {data,plain,html} = clipboardFormats(selection);
    e.clipboardData.setData('text/html', html);
    e.clipboardData.setData('text/plain', plain ?? data);
    e.preventDefault();
    if (event === 'cut') {
      act(() => { for (const it of selection) if (!it.locked) yItems.delete(it.id); });
      S.sel.clear(); invalidate();
    }
  });
  function lodlPayload(html) {
    if (!html || !html.includes('data-lodl=')) return '';
    const template = document.createElement('template');
    template.innerHTML = html;
    const data = template.content.querySelector('span[data-lodl]')?.dataset.lodl;
    return data?.startsWith(CLIP_MARK) ? data : '';
  }
  function validClipboardItem(it) {
    if (!it || !Number.isFinite(it.x) || !Number.isFinite(it.y) ||
        (it.s != null && !(Number.isFinite(it.s) && it.s>0))) return false;
    switch (it.type) {
      case 'region': return Number.isFinite(it.w) && Number.isFinite(it.h) && Array.isArray(it.rings) &&
        it.rings.length>0 && it.rings.every(r=>Array.isArray(r) && r.length>=6 && r.length%2===0 && r.every(Number.isFinite));
      case 'stroke': return Array.isArray(it.pts) && it.pts.length >= 3 && it.pts.length%3===0 && it.pts.every(Number.isFinite);
      case 'poly': return Array.isArray(it.pts) && it.pts.length>0 && it.pts.every(p=>Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      case 'text': return typeof it.text==='string';
      case 'tex': return typeof it.tex==='string';
      case 'line': case 'arrow': return [it.x1,it.y1,it.x2,it.y2].every(Number.isFinite);
      case 'image': case 'note': case 'graph': case 'shade': case 'fig': case 'rect': case 'ellipse':
        return Number.isFinite(it.w) && Number.isFinite(it.h) && (it.type!=='image' || typeof it.src==='string');
      default: return false;
    }
  }
  // Both paste gestures use the same insertion rules. Prefer an actual file
  // over alternate encodings of that same clipboard item (HTML, URL, text).
  let pendingPaste = null;
  const clearPaste = () => { pendingPaste = null; };
  window.addEventListener('pointerdown', clearPaste, true);
  window.addEventListener('keydown', e => { if (e.key === 'Escape') clearPaste(); }, true);
  const pasteFileType = type => type.startsWith('image/') || type === 'application/pdf';
  function plainHTML(html) {
    if (!html) return '';
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const n of template.content.querySelectorAll('script,style,noscript')) n.remove();
    for (const n of template.content.querySelectorAll('br,div,p,li,tr')) n.after('\n');
    return template.content.textContent.trim();
  }
  async function pasteAt(at) {
    const page = S.page;
    const files = [], texts = [];
    const guidePaste = () => {
      if (page !== S.page) return;
      pendingPaste = { at, page, until:Date.now()+15000 };
      toast('Для вставки сюда нажмите ' + (isMac ? '⌘V' : 'Ctrl+V'), 5000, 'paste-guide');
    };
    try {
      if (navigator.clipboard?.read) {
        for (const item of await navigator.clipboard.read()) {
          if (item.types.includes('text/html')) {
            const native = lodlPayload(await (await item.getType('text/html')).text());
            if (native) {
              if (page === S.page) await pasteContent(at,[],native);
              return;
            }
          }
          const type = item.types.find(pasteFileType);
          if (type) { files.push(await item.getType(type)); continue; }
          const fmt = ['text/plain','text/uri-list','text/html'].find(t=>item.types.includes(t));
          if (fmt) {
            const text = await (await item.getType(fmt)).text();
            texts.push(fmt === 'text/html' ? plainHTML(text) : text);
          }
        }
      } else if (navigator.clipboard?.readText) texts.push(await navigator.clipboard.readText());
      else throw Error('Clipboard unavailable');
    } catch { return guidePaste(); }
    if (page === S.page) await pasteContent(at, files, texts.join('\n'));
  }
  window.addEventListener('paste', async e => {
    const dt = e.clipboardData;
    if (!dt || isTyping(e)) return;
    e.preventDefault();
    const menuPoint = document.querySelector('.paste-here')?.pastePoint;
    const at = menuPoint?.page === S.page ? menuPoint.at
      : pendingPaste?.page === S.page && Date.now() < pendingPaste.until ? pendingPaste.at
      : hover ? toWorld(hover.sx, hover.sy) : toWorld(W / 2, H / 2);
    toasts.querySelector('[data-key="paste-guide"]')?.remove();
    clearPaste();
    closePopovers();
    const html = dt.getData('text/html');
    const native = lodlPayload(html);
    await pasteContent(at, native ? [] : [...dt.files], native || dt.getData('text/plain') || dt.getData('text/uri-list') || plainHTML(html));
  });
  async function pasteContent(at, files, text) {
    const supported = files.filter(f=>pasteFileType(f.type) || /\.pdf$/i.test(f.name));
    if (supported.length) { await insertFiles(supported, at); return; }
    if (text && text.startsWith(CLIP_MARK)) {
      let arr; try { arr = JSON.parse(text.slice(CLIP_MARK.length)); } catch {}
      if (!Array.isArray(arr) || !arr.length || !arr.every(validClipboardItem)) {
        toast('Не удалось прочитать объекты Lodl'); return;
      }
      let b = [Infinity, Infinity]; for (const it of arr) { b = [Math.min(b[0], it.x), Math.min(b[1], it.y)]; }
      let ids = [], z = zTop(S.page);
      act(() => { ids = cloneItems(arr.map((it, k) => ({ ...it, id: it.id || 'c' + k })), (it) => ({ page: S.page, z: z++, x: it.x - b[0] + at[0], y: it.y - b[1] + at[1] })); });
      setTool('select', { noToggle: true }); S.sel = new Set(ids); invalidate();
    } else if (text && text.trim()) {
      const id = uid();
      // длинные строки из буфера переносим по словам, чтобы текст не уходил в одну бесконечную строку
      const wrap = (line) => { const out = []; let cur = ''; for (const w of line.split(/(\s+)/)) { if ((cur + w).length > 70 && cur.trim()) { out.push(cur.trimEnd()); cur = w.trimStart(); } else cur += w; } out.push(cur); return out.join('\n'); };
      const txt = text.slice(0, 5000).replace(/\r\n?/g, '\n').split('\n').map((l) => (l.length > 70 ? wrap(l) : l)).join('\n');
      act(() => addItem({ id, type: 'text', page: S.page, z: zTop(S.page), x: at[0], y: at[1], s: 1, fs: sz('text'), color: prefs.penColor, text: txt }));
      setTool('select', { noToggle: true }); S.sel = new Set([id]); invalidate();
    } else toast('Буфер пуст или формат не поддерживается. Вставьте текст, изображение или PDF.',4000);
  }
  const isTyping = (e) => { const t = document.activeElement; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.closest('.modal, .am-back, .hp')); };
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const at = toWorld(e.clientX, e.clientY);
    await insertFiles([...(e.dataTransfer?.files || [])], at);
  });

  // ---------- картинки и PDF ----------
  let pickAt = null;
  const fileIn = el('input', { type: 'file', accept: 'image/*,application/pdf,.pdf', multiple: true, hidden: true });
  fileIn.addEventListener('change', async () => {
    const at = pickAt || toWorld(W / 2, H / 3);
    const files = [...fileIn.files]; fileIn.value = '';
    await insertFiles(files, at);
  });
  document.body.append(fileIn);
  function pickFile(at) { pickAt = at; fileIn.click(); }
  let insertBatch = false;
  async function insertFiles(files, at) {
    const page = S.page;
    S.sel = new Set(); insertBatch = true;
    try { let k = 0; for (const f of files) { if (S.page !== page) break; await insertFile(f, [at[0] + k * 30, at[1] + k * 30]); k++; } } finally { insertBatch = false; }
  }
  async function insertFile(f, at, center = false) {
    const page = S.page;
    if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) return insertPdf(f, center ? [at[0] - 450, at[1] - 300] : at);
    if (!f.type.startsWith('image/')) { toast('Этот тип файла не поддерживается: ' + (f.name || f.type)); return; }
    let img;
    try { img = await compressImage(f, 1800); } catch { toast(`Не удалось открыть картинку «${f.name || 'без имени'}». Похоже, файл повреждён.`, 4000); return; }
    if (S.page !== page) return;
    const { src, w, h } = img;
    const maxW = (W * 0.55) / S.view.z, maxH = (H * 0.6) / S.view.z;
    const k = Math.min(1, maxW / w, maxH / h);
    const id = uid();
    const x = center ? at[0] - (w * k) / 2 : at[0], y = center ? at[1] - (h * k) / 2 : at[1];
    act(() => addItem({ id, type: 'image', page: S.page, z: zTop(S.page), x, y, s: 1, w: w * k, h: h * k, src }));
    // сразу выделяем — можно тут же перетащить или растянуть
    if (S.tool !== 'select') setTool('select', { noToggle: true });
    if (!insertBatch) S.sel = new Set(); S.sel.add(id); invalidate();
    return id;
  }
  async function compressImage(blob, maxSide) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const cx = c.getContext('2d'); cx.drawImage(bmp, 0, 0, w, h);
    let src = c.toDataURL('image/webp', 0.86);
    if (!src.startsWith('data:image/webp')) src = c.toDataURL('image/jpeg', 0.86);
    if (blob.size < 250000 && blob.type === 'image/png' && k === 1) src = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    return { src, w, h };
  }
  async function insertPdf(f, at) {
    const destination = S.page;
    try {
      const pdfjs = await import('./pdf.js');
      const pdf = await pdfjs.load(await f.arrayBuffer());
      const n = Math.min(pdf.numPages, 40);
      let y = at[1]; const ids = [];
      for (let i = 1; i <= n; i++) {
        const page = await pdf.getPage(i);
        const vp1 = page.getViewport({ scale: 1 });
        const scale = Math.min(2.2, 1500 / vp1.width);
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: cx, viewport: vp }).promise;
        if (S.page !== destination) return;
        let src = c.toDataURL('image/webp', 0.82); if (!src.startsWith('data:image/webp')) src = c.toDataURL('image/jpeg', 0.85);
        const w = 900, h = (900 * c.height) / c.width; const id = uid(); ids.push(id);
        act(() => addItem({ id, type: 'image', page: S.page, z: zTop(S.page), x: at[0], y, s: 1, w, h, src, locked: true }));
        y += h + 30;
        if (n > 2) toast(`Страница ${i} из ${n}`, 900);
      }
      if (n < pdf.numPages) toast(`Вставлены первые ${n} страниц из ${pdf.numPages}`, 4000);
    } catch (e) { console.error(e); toast(/password/i.test(String(e?.message || e)) ? 'PDF защищён паролем. Снимите пароль и вставьте файл ещё раз.' : 'Не получилось открыть PDF. Похоже, файл повреждён.', 5000); }
  }

  // ---------- сохранение и экспорт ----------
  function download(blob, name) { const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
  const stamp = () => new Date().toLocaleDateString('ru-RU').replace(/\./g, '-');
  function exportLesson() {
    const u = Y.encodeStateAsUpdate(doc);
    let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    download(new Blob([JSON.stringify({ format: 'doska', v: 1, room, saved: new Date().toISOString(), update: btoa(s) })], { type: 'application/json' }), `Урок ${stamp()}.doska`);
  }
  // Урок из файла .doska добавляется на новые листы этой доски (ничего на доске не заменяет).
  // Так можно вернуть урок после смены браузера или режима инкогнито: сохранили Ctrl+S — открыли здесь.
  function importLesson() {
    const inp = el('input', { type: 'file', accept: '.doska,.json' });
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try {
        const o = JSON.parse(await f.text());
        if (o.format !== 'doska') throw new Error('это не файл урока');
        const src = new Y.Doc();
        Y.applyUpdate(src, Uint8Array.from(atob(o.update), (c) => c.charCodeAt(0)));
        const sp = src.getMap('pages'), si = src.getMap('items');
        const srcPages = [...sp.entries()].filter(([, m]) => !m.get('deletedAt')).map(([id, m]) => ({ id, name: m.get('name') || 'Лист', order: m.get('order') || 0 })).sort((a, b) => a.order - b.order);
        const byPage = new Map(srcPages.map((p) => [p.id, []]));
        si.forEach((m) => { const it = m.toJSON(); if (byPage.has(it.page)) byPage.get(it.page).push(it); });
        const withItems = srcPages.filter((p) => byPage.get(p.id).length);
        if (!withItems.length) { toast('В файле нет записей'); return; }
        const base = f.name.replace(/\.(doska|json)$/i, '').slice(0, 24);
        let after = S.page, first = null;
        for (const p of withItems) {
          const nm = (withItems.length > 1 ? `${base} · ${p.name}` : base).slice(0, 30);
          const nid = addPage(nm, after); after = nid; first = first || nid;
          act(() => cloneItems(byPage.get(p.id), () => ({ page: nid })));
        }
        setPage(first); requestAnimationFrame(fitContent);
      } catch (e) { toast(/файл урока/.test(e.message) ? 'Не удалось открыть: ' + e.message : 'Не удалось открыть: файл повреждён или это не файл урока', 4000); }
    };
    inp.click();
  }
  function renderPageCanvas(pageId, maxSide = 6000, jpeg = false) {
    const a = pageItems(pageId).filter((it) => !it._empty);
    if (!a.length) return null;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const it of a) { const w = worldBox(it); b = [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])]; }
    const pad = 40; b = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
    const k = Math.min(2, maxSide / Math.max(b[2] - b[0], b[3] - b[1]));
    const c = document.createElement('canvas'); c.width = Math.ceil((b[2] - b[0]) * k); c.height = Math.ceil((b[3] - b[1]) * k);
    const cx = c.getContext('2d');
    const v = { x: -b[0] * k, y: -b[1] * k, z: k };
    drawBackground(cx, yMeta.get('bg') || 'grid', v, c.width, c.height);
    cx.setTransform(k, 0, 0, k, v.x, v.y);
    // в файле ответы под шторками не видны даже бледно
    setShadePeek(false);
    try { for (const it of a) { if (hiddenByShade(it) || (it.type === 'shade' && it.open)) continue; drawItem(cx, it, null, k); } } finally { setShadePeek(false); }
    return c;
  }
  async function exportPng() {
    const c = renderPageCanvas(S.page); if (!c) { toast('Лист пустой'); return; }
    c.toBlob((bl) => download(bl, `${pages().find((p) => p.id === S.page)?.name || 'Лист'} ${stamp()}.png`), 'image/png');
  }
  async function exportPdf() {
    const imgs = [];
    for (const p of pages()) {
      const c = renderPageCanvas(p.id, 3000); if (!c) continue;
      const bl = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      imgs.push({ w: c.width, h: c.height, data: new Uint8Array(await bl.arrayBuffer()) });
    }
    if (!imgs.length) { toast('Доска пустая'); return; }
    download(makePdf(imgs), `Урок ${stamp()}.pdf`);
  }
  function makePdf(imgs) {
    // минимальный PDF: каждая страница — одна JPEG-картинка
    const enc = new TextEncoder(); const parts = []; const offs = []; let len = 0;
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const n = imgs.length; const kids = [];
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    offs[1] = len; push('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');
    for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
    offs[2] = len; push(`2 0 obj<</Type/Pages/Count ${n}/Kids[${kids.join(' ')}]>>endobj\n`);
    imgs.forEach((im, i) => {
      const pid = 3 + i * 3, iid = pid + 1, cid = pid + 2;
      const scale = Math.min(1, 1190 / Math.max(im.w, im.h)); // не больше A3 по длинной стороне
      const pw = (im.w * scale).toFixed(2), ph = (im.h * scale).toFixed(2);
      offs[pid] = len; push(`${pid} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pw} ${ph}]/Resources<</XObject<</I ${iid} 0 R>>>>/Contents ${cid} 0 R>>endobj\n`);
      offs[iid] = len; push(`${iid} 0 obj<</Type/XObject/Subtype/Image/Width ${im.w}/Height ${im.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${im.data.length}>>stream\n`); push(im.data); push('\nendstream endobj\n');
      const content = `q ${pw} 0 0 ${ph} 0 0 cm /I Do Q`;
      offs[cid] = len; push(`${cid} 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n`);
    });
    const total = 3 + n * 3; const xref = len;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    push(x + `trailer<</Size ${total}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  // ---------- подсказки ----------
  // Вместо системных: светлые и спокойные, справа внизу у масштаба, появляются плавно. Атрибут title переносится в data-tip.
  const tipEl = el('div', { class: 'tip', role: 'tooltip' }); document.body.append(tipEl);
  let tipFor = null, tipTimer = 0, tipXY = [0, 0];
  const hideTip = () => { clearTimeout(tipTimer); tipFor = null; tipEl.classList.remove('on'); };
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest ? e.target.closest('[title],[data-tip]') : null;
    if (t && t.hasAttribute('title')) { const v = t.getAttribute('title'); t.removeAttribute('title'); if (v) t.dataset.tip = v; }
    if (t === tipFor) return;
    hideTip();
    if (!t || !t.dataset.tip || e.pointerType === 'touch') return;
    tipFor = t; tipXY = [e.clientX, e.clientY];
    tipTimer = setTimeout(() => {
      if (tipFor !== t || !document.body.contains(t)) return;
      // всегда в одном месте: справа внизу, слева от масштаба; если там что-то открыто — над масштабом
      tipEl.textContent = t.dataset.tip;
      const r = tipEl.getBoundingClientRect(), z = zoomBar.getBoundingClientRect();
      let x = z.left - 10 - r.width, y = z.top + (z.height - r.height) / 2;
      const hits = (bx) => !(x + r.width + 6 <= bx.left || x - 6 >= bx.right || y + r.height + 6 <= bx.top || y - 6 >= bx.bottom);
      const obst = [toolbar, selBar, mat?.el, topLeft, topRight, ...popovers].filter((n) => n && !n.hidden && document.body.contains(n));
      if (x < 8 || obst.some((n) => hits(n.getBoundingClientRect()))) { x = z.right - r.width; y = z.top - 10 - r.height; }
      for (let k = 0; k < 6; k++) {
        const o = obst.find((n) => hits(n.getBoundingClientRect())); if (!o) break;
        y = o.getBoundingClientRect().top - 10 - r.height;
      }
      tipEl.style.left = Math.round(x) + 'px';
      tipEl.style.top = Math.round(y) + 'px';
      tipEl.classList.add('on');
    }, 500);
  }, true);
  document.addEventListener('pointermove', (e) => { if (tipFor && !tipEl.classList.contains('on')) tipXY = [e.clientX, e.clientY]; }, true);
  for (const ev of ['pointerdown', 'wheel', 'keydown']) document.addEventListener(ev, hideTip, true);
  document.addEventListener('pointerout', (e) => { if (tipFor && !e.relatedTarget) hideTip(); }, true);
  // системная подсказка не должна успеть появиться: title снимаем сразу, как только он появился в документе
  const untitle = (n) => { if (n.nodeType !== 1) return; const v = n.getAttribute('title'); if (v != null) { n.removeAttribute('title'); if (v) n.dataset.tip = v; } };
  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === 'attributes') untitle(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) { untitle(n); n.querySelectorAll('[title]').forEach(untitle); }
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
  document.querySelectorAll('[title]').forEach(untitle);

  // ---------- интерфейс ----------
  const icon = (name) => { const s = el('span', { class: 'ic', html: ICONS[name] || '' }); return s; };
  const popovers = new Set();
  function closePopovers() { stopAim(); groupPop = null; for (const p of popovers) p.remove(); popovers.clear(); if (S.justDrawn) invalidate(false); }
  function popoverAt(x, y, content, anchorRow = null) {
    closePopovers();
    const p = el('div', { class: 'panel pop' }, content);
    document.body.append(p); popovers.add(p);
    // Keep the clickable row reachable even inside the usual outer margin.
    const edgeX = anchorRow && Math.min(x, W - x) < 16;
    const edgeY = anchorRow && Math.min(y, H - y) < 16;
    if (edgeX) p.style.paddingInline = '0';
    if (edgeY) p.style.paddingBlock = '0';
    const marginX = edgeX ? 0 : 8, marginY = edgeY ? 0 : 8;
    const pr = p.getBoundingClientRect();
    p.style.left = clamp(anchorRow ? x - pr.width / 2 : x, marginX, W - pr.width - marginX) + 'px';
    p.style.top = clamp(y, marginY, H - pr.height - marginY) + 'px';
    if (anchorRow) {
      const placeRow = () => {
        const row = anchorRow.getBoundingClientRect();
        const offset = row.top - p.getBoundingClientRect().top + row.height / 2;
        p.style.top = clamp(y - offset, marginY, H - pr.height - marginY) + 'px';
        p.scrollTop += anchorRow.getBoundingClientRect().top + row.height / 2 - y;
      };
      placeRow();
      const row = anchorRow.getBoundingClientRect();
      if (y < row.top || y >= row.bottom) {
        // At a screen edge, put the shortcut in the nearest reachable slot.
        const others = [...p.querySelectorAll('.mi')].filter(b => b !== anchorRow);
        const slot = others.find(b => b.getBoundingClientRect().bottom > y);
        if (y < others[0].getBoundingClientRect().top) p.prepend(anchorRow);
        else if (slot && y < row.top) slot.before(anchorRow);
        else if (slot) slot.after(anchorRow);
        else p.append(anchorRow);
        placeRow();
      }
    }
    p.addEventListener('pointerdown', (e) => e.stopPropagation());
    p.addEventListener('contextmenu', (e) => e.preventDefault());
    setTimeout(() => document.addEventListener('pointerdown', function h(e) { if (!p.contains(e.target)) { p.remove(); popovers.delete(p); document.removeEventListener('pointerdown', h, true); } }, true), 0);
    return p;
  }
  function popover(anchor, content, align = 'left') {
    closePopovers();
    const p = el('div', { class: 'panel pop' }, content);
    document.body.append(p); popovers.add(p);
    // место окна считаем от его настоящего размера; если содержимое потом поменяло высоту — p.place() ставит заново,
    // чтобы окно всегда прилегало к своей кнопке (при нижней панели — нижним краем к панели)
    p.place = () => {
      // панель инструментов могла перерисоваться (выбор инструмента), тогда берём новую кнопку той же группы
      if (!anchor.isConnected && p.dataset.grp) anchor = toolbar.querySelector(`[data-grp="${p.dataset.grp}"]`) || anchor;
      if (!anchor.isConnected) return;
      const r = anchor.getBoundingClientRect(); const pr = p.getBoundingClientRect();
      const flip = selBar.contains(anchor) && H - r.bottom < pr.height + 16 && r.top > H - r.bottom;
      const side = toolbar.contains(anchor) ? (prefs.barPos || 'top') : flip ? 'bottom' : 'top';
      // окна у панели инструментов — по центру своей кнопки (у края экрана сдвигаются, чтобы не обрезаться)
      const onBar = toolbar.contains(anchor);
      const midX = r.left + r.width / 2 - pr.width / 2, midY = r.top + r.height / 2 - pr.height / 2;
      if (side === 'right') { // слева от кнопки
        p.style.left = Math.max(8, r.left - 8 - pr.width) + 'px';
        p.style.top = clamp(midY, 8, H - pr.height - 8) + 'px';
      } else if (side === 'left') { // справа от кнопки
        p.style.left = Math.min(W - pr.width - 8, r.right + 8) + 'px';
        p.style.top = clamp(midY, 8, H - pr.height - 8) + 'px';
      } else {
        p.style.top = (side === 'bottom' ? Math.max(8, r.top - 8 - pr.height) : r.bottom + 8) + 'px';
        p.style.left = clamp(onBar ? midX : align === 'right' ? r.right - pr.width : r.left, 8, W - pr.width - 8) + 'px';
      }
    };
    p.place();
    p.addEventListener('pointerdown', (e) => e.stopPropagation());
    setTimeout(() => document.addEventListener('pointerdown', function h(e) {
      if (!document.body.contains(p)) { document.removeEventListener('pointerdown', h, true); return; }
      if (p.contains(e.target) || (p.classList.contains('selection-more') && anchor.contains(e.target))) return;
      // щелчок по кнопке, у которой открыто это окно, его не закрывает (окно закрывается, когда уводишь курсор)
      if (p.dataset.grp && e.target.closest && e.target.closest(`[data-grp="${p.dataset.grp}"]`)) return;
      p.remove(); popovers.delete(p); if (groupPop && groupPop.el === p) closeGroupPop();
      document.removeEventListener('pointerdown', h, true);
    }, true), 0);
    return p;
  }

  const FIG_IDS = Object.keys(FIGS).filter((k) => k !== 'axes').map((k) => 'fig:' + k); // оси координат убраны из меню, старые на досках по-прежнему видны
  if (prefs.last_shapes === 'fig:axes') prefs.last_shapes = 'line';
  const GROUPS = {
    shapes: { tools: ['line', 'dline', 'arrow', 'darrow', 'arrow2', 'arrowin', 'rect', 'ellipse', 'circle', 'poly', ...FIG_IDS], name: 'Фигуры',
      sections: [['Основные', ['line', 'dline', 'arrow', 'darrow', 'arrow2', 'arrowin', 'rect', 'ellipse', 'circle', 'poly']],
        ['Планиметрия', FIG_IDS.filter((id) => FIGS[id.slice(4)].g === 'plane')],
        ['Тригонометрия', FIG_IDS.filter((id) => FIGS[id.slice(4)].g === 'wave')],
        ['Стереометрия', FIG_IDS.filter((id) => FIGS[id.slice(4)].g === 'solid')],
        ['Разное', FIG_IDS.filter((id) => FIGS[id.slice(4)].g === 'deco')]] },
    more: { tools: ['note', 'image'], name: 'Ещё', sections: [['', ['note', 'image']]] },
  };
  // Порядок по умолчанию: ладонь, выделение, ручки (основная, пунктир, маркер), ластик | фигуры | текст, формула, график, картинка | цвета.
  // Каждый может поменять порядок и спрятать лишнее: меню → «Кнопки на панели…» (хранится в этом браузере).
  const BAR_DEFAULT = ['hand', 'select', 'pen', 'dpen', 'hl', 'eraser', 'bucket', '|', '@shapes', '|', 'text', 'tex', 'graph', 'image', 'laser'];
  const barOrder = () => {
    const known = new Set(BAR_DEFAULT.filter((b) => b !== '|'));
    let ord = Array.isArray(prefs.barOrder) ? prefs.barOrder.filter((b) => b === '|' || known.has(b)) : BAR_DEFAULT.slice();
    for (const b of known) if (!ord.includes(b)) ord.push(b); // новые кнопки из обновлений — в конец
    return ord;
  };
  function barList() {
    const hidden = new Set(prefs.barHidden || []);
    const out = [];
    for (const b of barOrder()) {
      if (b === '|') { if (out.length && out[out.length - 1] !== '|') out.push('|'); continue; }
      if (!hidden.has(b)) out.push(b);
    }
    while (out[out.length - 1] === '|') out.pop();
    return out;
  }
  const toolDef = (id) => TOOLS.find((t) => t.id === id);
  function toolIcon(id) {
    if (id === 'bucket' && clearingFill) return 'bucketOff';
    if (id === 'eraser' && prefs.eraserPrecise) return 'eraserPrecise';
    return id;
  }
  const iconHtml = (id) => (id.startsWith('fig:') ? figIcon(id.slice(4)) : ICONS[toolIcon(id)] || '');
  const HOVER_MS = 120; // сколько держать курсор на кнопке, чтобы раскрылся список
  let hoverTimer = 0;
  var groupPop = null; // closePopovers может вызываться при инициализации
  function cancelGroupClose() {}
  const popOpen = (gname) => !!(groupPop && groupPop.gname === gname && document.body.contains(groupPop.el));
  // Выпадающее окно у кнопки: курсор ушёл с кнопки и с окна — окно сразу исчезает.
  // Между кнопкой и окном — невидимый «мостик», чтобы по дороге вниз окно не закрылось.
  function hoverPop(pop, anchor, gname) {
    const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
    let bx, by, bw, bh;
    if (pr.left >= r.right - 1) { bx = r.right - 2; bw = pr.left - r.right + 4; by = Math.min(r.top, pr.top); bh = Math.max(r.bottom, pr.bottom) - by; } // окно справа
    else if (pr.right <= r.left + 1) { bx = pr.right - 2; bw = r.left - pr.right + 4; by = Math.min(r.top, pr.top); bh = Math.max(r.bottom, pr.bottom) - by; } // окно слева
    else if (pr.bottom <= r.top + 1) { by = pr.bottom - 2; bh = r.top - pr.bottom + 4; bx = Math.min(r.left, pr.left); bw = Math.max(r.right, pr.right) - bx; } // окно сверху
    else { by = r.bottom - 2; bh = Math.max(4, pr.top - r.bottom + 4); bx = Math.min(r.left, pr.left); bw = Math.max(r.right, pr.right) - bx; } // окно снизу
    const bridge = el('div', { class: 'pop-bridge', style: `left:${bx}px;top:${by}px;width:${Math.max(4, bw)}px;height:${Math.max(4, bh)}px` });
    document.body.append(bridge); popovers.add(bridge);
    const gp = { gname, el: pop, bridge };
    groupPop = gp; pop.dataset.grp = gname;
    pop.addEventListener('pointerleave', scheduleGroupClose);
    bridge.addEventListener('pointerleave', scheduleGroupClose);
    return gp;
  }
  function closeGroupPop() {
    stopAim();
    const gp = groupPop; groupPop = null; if (!gp) return;
    gp.el.remove(); gp.bridge?.remove(); popovers.delete(gp.el); popovers.delete(gp.bridge);
    if (S.justDrawn) invalidate(false); // подсветка только что нарисованной фигуры гаснет вместе с окном
  }
  // Курсор ушёл с кнопки наискосок к окну: окно не закрываем, пока он движется внутри треугольника
  // от точки ухода к ближнему краю окна (так делают меню в macOS). Свернул в сторону или замер — окно закрывается.
  var aim = null; // var: closeGroupPop может вызваться раньше этой строки
  function stopAim() { if (!aim) return; document.removeEventListener('pointermove', aim.mv, true); clearTimeout(aim.t); aim = null; }
  const insideGroup = (gp, target) => target?.nodeType === 1 &&
    (gp.el.contains(target) || gp.bridge.contains(target) || target.closest(`[data-grp="${gp.gname}"]`));
  // После отрыва пера браузер может потерять цель или сменить её без pointerleave
  // (захват ползунком, перерисовка кнопок). Проверяем и первое движение над доской.
  function trackPenMenu(e) {
    const gp = groupPop;
    if (!gp || e.pointerType !== 'pen' || e.buttons) return;
    const to = e.type === 'pointerup' ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
    if (insideGroup(gp, to)) { stopAim(); return; }
    if (!aim && to) scheduleGroupClose(e, to);
  }
  document.addEventListener('pointermove', trackPenMenu, true);
  document.addEventListener('pointerup', trackPenMenu, true);
  function scheduleGroupClose(e, to = e?.relatedTarget) {
    const gp = groupPop; if (!gp) return;
    if (e?.pointerType === 'touch' || (e?.pointerType === 'pen' && (e.buttons || !to))) return;
    if (insideGroup(gp, to)) { stopAim(); return; }
    stopAim();
    const x0 = e && e.clientX, y0 = e && e.clientY;
    if (!e || !Number.isFinite(x0) || !gp.el.isConnected) { closeGroupPop(); return; }
    const r = gp.el.getBoundingClientRect(), M = 28;
    // ближний к курсору край окна, расширенный на M с обеих сторон
    let c1, c2;
    if (y0 <= r.top) { c1 = [r.left - M, r.top]; c2 = [r.right + M, r.top]; }
    else if (y0 >= r.bottom) { c1 = [r.left - M, r.bottom]; c2 = [r.right + M, r.bottom]; }
    else if (x0 <= r.left) { c1 = [r.left, r.top - M]; c2 = [r.left, r.bottom + M]; }
    else if (x0 >= r.right) { c1 = [r.right, r.top - M]; c2 = [r.right, r.bottom + M]; }
    else { closeGroupPop(); return; }
    const side = (ax, ay, bx, by, px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const inTri = (px, py) => {
      // точку ухода чуть отодвигаем назад, чтобы дрожание руки на старте не закрывало окно
      const cx = (c1[0] + c2[0]) / 2, cy = (c1[1] + c2[1]) / 2, L = Math.hypot(cx - x0, cy - y0) || 1;
      const ax = x0 - ((cx - x0) / L) * 6, ay = y0 - ((cy - y0) / L) * 6;
      const d1 = side(ax, ay, c1[0], c1[1], px, py), d2 = side(c1[0], c1[1], c2[0], c2[1], px, py), d3 = side(c2[0], c2[1], ax, ay, px, py);
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    };
    const giveUp = () => { const g = groupPop; stopAim(); if (g === gp && !gp.el.matches(':hover') && !gp.bridge.matches(':hover')) closeGroupPop(); };
    aim = {
      t: setTimeout(giveUp, 350),
      mv: (ev) => {
        if (groupPop !== gp) { stopAim(); return; }
        const t = ev.target;
        if (insideGroup(gp, t)) { stopAim(); return; } // долетел до окна или вернулся на кнопку
        if (inTri(ev.clientX, ev.clientY)) { clearTimeout(aim.t); aim.t = setTimeout(giveUp, 350); return; }
        stopAim(); closeGroupPop();
      },
    };
    document.addEventListener('pointermove', aim.mv, true);
  }
  function renderToolbar() {
    clearTimeout(hoverTimer); // открытое окно остаётся привязанным: у новых кнопок тот же data-grp
    const keepScroll = [toolbar.scrollLeft, toolbar.scrollTop];
    toolbar.innerHTML = '';
    for (const b of barList()) {
      if (b === '|') { toolbar.append(el('div', { class: 'sep' })); continue; }
      if (b[0] === '@') {
        const gname = b.slice(1); const grp = GROUPS[gname];
        const active = grp.tools.includes(S.tool);
        const last = active ? S.tool : (prefs['last_' + gname] && grp.tools.includes(prefs['last_' + gname]) ? prefs['last_' + gname] : grp.tools[0]);
        const show = gname === 'more' && !active ? 'more' : last;
        const btn = el('button', {
          class: 'tbtn grp' + (active ? ' on' : ''), 'data-grp': gname,
          title: gname === 'shapes' ? 'Фигуры' : 'Ещё',
        }, el('span', { class: 'ic', html: show === 'more' ? ICONS.more : iconHtml(show) }), el('span', { class: 'tri' }));
        // Список открывается сам, если задержать курсор на кнопке (полоска внизу показывает отсчёт)
        btn.style.setProperty('--hover-ms', HOVER_MS + 'ms');
        btn.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'mouse' || popOpen(gname)) return; // перо и палец над панелью окна сами не открывают
          clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { btn.classList.remove('hovering'); if (btn.isConnected && btn.matches(':hover') && !gesture) openGroup(); }, HOVER_MS);
        });
        btn.addEventListener('pointerleave', (e) => { clearTimeout(hoverTimer); btn.classList.remove('hovering'); scheduleGroupClose(e); });
        // щелчок: выбрать (если это фигуры) и оставить окно открытым — закроется, когда уведёте курсор
        btn.onclick = () => {
          clearTimeout(hoverTimer); btn.classList.remove('hovering');
          if (gname === 'shapes' && !active) setTool(last);
          // выбор инструмента перерисовал панель: окно открываем у новой кнопки, иначе оно улетает в угол
          if (!btn.isConnected) { const nb = toolbar.querySelector(`[data-grp="${gname}"]`); if (nb && !popOpen(gname)) nb.click(); return; }
          if (!popOpen(gname)) openGroup();
        };
        const openGroup = () => {
          cancelGroupClose();
          const secs = grp.sections.map(([title, ids]) => [
              title ? el('div', { class: 'mh' }, title) : null,
              el('div', { class: gname === 'more' ? 'mlist' : 'fig-grid' }, ids.map((t) => {
                const d = toolDef(t);
                const label = d.name + (d.key ? ` (${d.key})` : '');
                const pick = () => { closePopovers(); setTool(t, { noToggle: true }); };
                if (gname === 'more') return el('button', { class: 'mi', onclick: pick }, el('span', { class: 'mi-l' }, el('span', { class: 'ic', html: iconHtml(t) }), d.name), el('kbd', {}, d.key));
                const bb = el('button', { class: 'figbtn' + (S.tool === t ? ' on' : ''), title: label, onclick: pick },
                  el('span', { class: 'ic', html: iconHtml(t) }));
                return bb;
              })),
            ]).flat();
          // фигуры: список прокручивается (стереометрия — ниже, колесом), толщина всегда видна внизу
          const scroll = gname === 'shapes' ? el('div', { class: 'fig-scroll' }, secs) : null;
          const pop = popover(btn, scroll ? [scroll, shapeSizeRow()] : secs);
          if (scroll) {
            pop.classList.add('fig-pop');
            const stereo = [...scroll.querySelectorAll('.mh')].find((h) => /стерео/i.test(h.textContent));
            if (stereo) { scroll.style.maxHeight = Math.max(120, stereo.offsetTop - scroll.offsetTop + 22) + 'px'; } // виден краешек заголовка — понятно, что ниже есть ещё
            scroll.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
            pop.place(); // высота стала меньше — придвигаем окно к кнопке
          }
          hoverPop(pop, btn, gname);
          if (gname === 'shapes' && S.justDrawn) invalidate(false); // подсветить фигуру, которую сейчас поменяем
        };
        toolbar.append(btn);
        continue;
      }
      const t = toolDef(b);
      const hasOptions = !!SIZE_OF[t.id] || t.id === 'bucket';
      const tb = el('button', {
        class: 'tbtn' + (S.tool === t.id ? ' on' : ''), title: `${t.name} (${t.key})${t.id === 'laser' ? ' — ' + t.hint : ''}`, 'aria-label': t.name, 'data-grp': 'size:' + t.id,
        // повторный щелчок по выбранному перу/ластику/тексту — открыть толщину
        onclick: () => {
          clearTimeout(hoverTimer);
          const wasOn = S.tool === t.id;
          if (!wasOn || !hasOptions) setTool(t.id); // V ещё раз — лассо, как раньше
          // пером и пальцем: первое касание — только выбрать инструмент, окно толщины — по второму касанию
          if (hasOptions && !popOpen('size:' + t.id) && (wasOn || !penTapNow)) { const nb = toolbar.querySelector(`[data-grp="size:${t.id}"]`) || tb; openSizePop(t.id, nb); }
        },
      }, icon(toolIcon(t.id)));
      if (t.id !== 'image') tb.setAttribute('aria-pressed', String(S.tool === t.id));
      if (hasOptions) {
        tb.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'mouse' || popOpen('size:' + t.id)) return;
          clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { if (tb.isConnected && tb.matches(':hover') && !gesture) openSizePop(t.id, tb); }, HOVER_MS); // только если курсор всё ещё на кнопке
        });
        tb.addEventListener('pointerleave', (e) => { clearTimeout(hoverTimer); scheduleGroupClose(e); });
      }
      toolbar.append(tb);
    }
    toolbar.append(el('div', { class: 'sep' }));
    const cur = currentColor();
    const colorBtns = () => paletteFor(S.tool).map((c, i) => el('button', { class: 'cbtn' + (c === cur ? ' on' : ''), title: `${COLOR_NAMES[i]} — ${i + 1}`, 'aria-label': COLOR_NAMES[i], 'aria-pressed': String(c === cur), style: `--c:${c};--tick:${i >= 6 ? '#263243' : 'white'}`, onclick: () => { if (popOpen('colors')) closeGroupPop(); setColor(c); } }));
    const vert = ['left', 'right'].includes(prefs.barPos);
    if (!vert) toolbar.append(el('div', { class: 'colors' }, colorBtns()));
    if (prefs.barPos !== 'bottom') {
      // сбоку цвета не занимают полпанели: одна кнопка текущего цвета, палитра — при наведении
      const cb = el('button', { class: 'tbtn cur-color', 'data-grp': 'colors', title: 'Цвет (1–8)', 'aria-label': 'Выбрать цвет' }, el('span', { class: 'swatch', style: `--c:${cur}` }), el('span', { class: 'tri' }));
      const openColors = () => { const pop = popover(cb, [el('div', { class: 'palette' }, colorBtns())]); pop.classList.add('pal-pop'); pop.place(); hoverPop(pop, cb, 'colors'); };
      cb.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'mouse' || popOpen('colors')) return; clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { if (cb.isConnected && cb.matches(':hover') && !gesture) openColors(); }, HOVER_MS); });
      cb.addEventListener('pointerleave', (e) => { clearTimeout(hoverTimer); scheduleGroupClose(e); });
      cb.onclick = () => { clearTimeout(hoverTimer); if (!popOpen('colors')) openColors(); };
      toolbar.append(cb);
    }
    if (typeof layoutBars === 'function') layoutBars();
    if (toolbar.userScrolled) { toolbar.scrollLeft = keepScroll[0]; toolbar.scrollTop = keepScroll[1]; } else centerCore();
  }
  // Узкий экран: панель прокручивается — сразу показываем середину (ручку, ластик), а не край
  // Кнопки — сразу по касанию. Перо и палец при нажатии почти всегда чуть сдвигаются, и браузер тогда
  // не считает это щелчком: кнопка «не реагирует с первого раза». Срабатываем сами, как только перо оторвали над кнопкой.
  let fastTap = null, fastDone = null; var penTapNow = false;
  let palmAt = 0;
  document.addEventListener('pointerdown', (e) => {
    // ладонь: пишут пером, а рука касается панели — такие касания не считаем нажатием кнопки
    if (e.pointerType === 'touch' && (Date.now() - penSeenAt < 1500 || (gesture && !gesture.touch)) && e.target.closest?.('.bar, .pop')) { fastTap = null; palmAt = performance.now(); e.preventDefault(); e.stopPropagation(); return; }
    if (e.pointerType === 'mouse' || e.button > 0) { fastTap = null; return; }
    const b = e.target.closest?.('button'); fastTap = b && !b.disabled && b.closest('.bar, .pop, .panel, .modal') ? { b, id: e.pointerId } : null;
  }, true);
  document.addEventListener('pointerup', (e) => {
    const f = fastTap; fastTap = null; if (!f || f.id !== e.pointerId || !document.body.contains(f.b)) return;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    if (!over || !(over === f.b || f.b.contains(over))) return;
    fastDone = { b: f.b, t: performance.now() };
    penTapNow = true; try { f.b.click(); } finally { penTapNow = false; }
  }, true);
  // настоящий щелчок, который браузер пришлёт следом, — уже лишний
  document.addEventListener('click', (e) => {
    if (e.isTrusted && e.pointerType === 'touch' && performance.now() - palmAt < 900) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    if (!e.isTrusted || !fastDone) return;
    // кнопка могла уже перерисоваться (новый элемент на том же месте) — гасим любой щелчок пера/пальца сразу после касания
    if (performance.now() - fastDone.t < 700 && (e.pointerType !== 'mouse' || e.target === fastDone.b || fastDone.b.contains(e.target))) { e.stopImmediatePropagation(); e.preventDefault(); }
    fastDone = null;
  }, true);
  // Правая кнопка по свободному месту панели (не по кнопке) — настройка кнопок
  toolbar.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (e.target.closest('button')) return;
    closePopovers(); barSettings();
  });
  function centerCore() {
    const pen = toolbar.querySelector('[data-grp="size:pen"]'); if (!pen) return;
    toolbar.progScroll = true;
    if (toolbar.classList.contains('vert')) toolbar.scrollTop = pen.offsetTop + pen.offsetHeight / 2 - toolbar.clientHeight / 2;
    else toolbar.scrollLeft = pen.offsetLeft + pen.offsetWidth / 2 - toolbar.clientWidth / 2;
    requestAnimationFrame(() => { toolbar.progScroll = false; });
  }
  toolbar.addEventListener('scroll', () => { if (!toolbar.progScroll) toolbar.userScrolled = true; }, { passive: true });
  toolbar.addEventListener('wheel', (e) => {
    if (toolbar.classList.contains('vert') || toolbar.scrollWidth <= toolbar.clientWidth ||
        e.ctrlKey || e.metaKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? toolbar.clientWidth : 1;
    toolbar.scrollLeft += e.deltaY * unit;
  }, { passive: false });

  const menuBtn = el('button', { class: 'tbtn', title: 'Меню', onclick: () => openMenu(menuBtn) }, icon('menu'));
  const pagesBox = el('div', { class: 'pages' });
  const verticalPages = () => getComputedStyle(pagesBox).flexDirection === 'column';
  function pageArrow(dir, label) {
    return el('button', { class: 'page-arrow ' + (dir < 0 ? 'prev' : 'next'), title: label,
      'aria-label': label, onclick: () => {
        const vertical = verticalPages();
        const size = vertical ? pagesBox.clientHeight : pagesBox.clientWidth;
        pagesBox.scrollBy({ [vertical ? 'top' : 'left']: dir * size,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      } });
  }
  const prevPage = pageArrow(-1, 'Прокрутить к предыдущим листам');
  const nextPage = pageArrow(1, 'Прокрутить к следующим листам');
  const pageNav = el('div', { class: 'page-nav' }, prevPage, pagesBox, nextPage);
  function updatePageArrows() {
    const vertical = verticalPages();
    const offset = vertical ? pagesBox.scrollTop : pagesBox.scrollLeft;
    const max = vertical ? pagesBox.scrollHeight - pagesBox.clientHeight : pagesBox.scrollWidth - pagesBox.clientWidth;
    prevPage.disabled = offset <= 1;
    nextPage.disabled = offset >= max - 1;
  }
  pagesBox.addEventListener('scroll', updatePageArrows, { passive: true });
  pagesBox.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.shiftKey || !e.deltaY || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    if (pagesBox.scrollWidth <= pagesBox.clientWidth + 1) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pagesBox.clientWidth : 1;
    pagesBox.scrollLeft += e.deltaY * unit;
    e.preventDefault();
  }, { passive: false });
  new ResizeObserver(() => { scrollActiveTab(); updatePageArrows(); }).observe(pagesBox);
  const titleBtn = el('button', { class: 'btitle', onclick: () => editTitle() });
  const menuTitle = el('span');
  const titleAction = el('button', { class: 'mi board-title-action', onclick: () => editTitle(menuBtn) }, menuTitle, icon('pen'));
  const titleTip = el('div', { class: 'ttip', hidden: true });
  titleBtn.addEventListener('pointerenter', () => { if (titleBtn.scrollWidth > titleBtn.clientWidth) { titleTip.textContent = boardTitle(); titleTip.hidden = false; const r = titleBtn.getBoundingClientRect(); titleTip.style.left = r.left + 'px'; titleTip.style.top = r.bottom + 6 + 'px'; } });
  titleBtn.addEventListener('pointerleave', () => { titleTip.hidden = true; });
  const addPageBtn = el('button', { class: 'page add', title: 'Новый лист — Shift+N', onclick: () => addPage() }, '+');
  topLeft.append(menuBtn, titleBtn, el('div', { class: 'sep' }), pageNav, addPageBtn);
  document.body.append(titleTip);
  const TITLE_MAX = 40;
  const boardTitle = () => yMeta.get('title') || '';
  function renderTitle() {
    const t = boardTitle();
    titleBtn.hidden = !t;
    titleBtn.textContent = t;
    titleBtn.title = 'Переименовать доску';
    titleTip.hidden = true;
    menuTitle.textContent = t || 'Назвать доску…';
    titleAction.setAttribute('aria-label', t ? 'Переименовать доску «' + t + '»' : 'Назвать доску');
    document.title = t ? t + ' · Lodl' : 'Lodl · онлайн-доска для занятий';
    const recent = LS.get('recent', []); const r = recent.find((x) => x.room === room);
    if (r && r.title !== t && yMeta.has('title')) {
      // The server rejects stale visits. A rename must be newer than the visit.
      r.title = t;
      r.t = Math.max(Date.now(), (r.t || 0) + 1);
      LS.set('recent', recent);
      if (SERVER && account()) pushBoard(r).catch(() => {});
    }
  }
  function editTitle(anchor = titleBtn) {
    titleTip.hidden = true;
    const inp = el('input', { class: 'inp title-inp', 'aria-label': 'Название доски', maxlength: TITLE_MAX, value: boardTitle(), placeholder: 'Например, Алгебра' });
    const counter = el('span', { class: 'small muted' });
    const upd = () => { counter.textContent = `${inp.value.length}/${TITLE_MAX}`; };
    inp.addEventListener('input', upd); upd();
    const save = () => { const v = inp.value.trim().slice(0, TITLE_MAX); doc.transact(() => yMeta.set('title', v), NOUNDO); closePopovers(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') closePopovers(); e.stopPropagation(); });
    popover(anchor, [el('div', { class: 'mh' }, 'Название доски'), el('div', { class: 'row' }, inp), el('div', { class: 'row end' }, counter, el('button', { class: 'btn primary', onclick: save }, 'Сохранить'))]);
    inp.focus(); inp.select();
  }
  yMeta.observe(() => renderTitle());
  function renderPages() {
    pagesBox.innerHTML = '';
    const sheets = pages();
    prevPage.hidden = nextPage.hidden = sheets.length <= 1;
    for (const p of sheets) {
      const b = el('button', { class: 'page' + (p.id === S.page ? ' on' : ''), 'data-page': p.id, title: p.name + ' — правая кнопка: переименовать, удалить и др.', onclick: () => setPage(p.id) }, p.name);
      b.classList.toggle('numbered-page', /^Лист \d+$/.test(p.name));
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); pageMenu(p.id, e.clientX, e.clientY); });
      pagesBox.append(b);
    }
    requestAnimationFrame(() => { scrollActiveTab(); updatePageArrows(); });
  }

  function openMenu(anchor) {
    const bg = yMeta.get('bg') || 'grid';
    const item = (label, f, hint) => el('button', { class: 'mi', onclick: () => { closePopovers(); f(); } }, label, hint ? el('span', { class: 'hint' }, hint) : null);
    const bgBtn = (id, label) => el('button', { class: 'chip' + (bg === id ? ' on' : ''), onclick: () => { doc.transact(() => yMeta.set('bg', id), NOUNDO); closePopovers(); } }, label);
    const scaleLabel = el('output', { for: 'panel-size' }, prefs.panelScale + '%');
    const scaleInput = el('input', { id: 'panel-size', type: 'range', min: 75, max: 175, step: 5, value: prefs.panelScale });
    scaleInput.oninput = () => {
      prefs.panelScale = Number(scaleInput.value);
      scaleLabel.textContent = prefs.panelScale + '%';
      document.documentElement.style.setProperty('--panel-scale', prefs.panelScale / 100);
      layoutBars();
      menu.place();
    };
    scaleInput.onchange = savePrefs;
    const menu = popover(anchor, [
      el('div', { class: 'panel-scale-control' },
        el('label', { for: 'panel-size' }, 'Размер панелей', scaleLabel), scaleInput,
        el('div', { class: 'panel-scale-ends' }, el('span', {}, 'Меньше'), el('span', {}, 'Больше'))),
      titleAction,
      el('div', { class: 'mh' }, 'Фон'), el('div', { class: 'row' }, bgBtn('grid', 'Клетка'), bgBtn('lines', 'Линейка'), bgBtn('dots', 'Точки'), bgBtn('plain', 'Чисто')),
      el('div', { class: 'mh' }, 'Вставить'),
      item('Картинку или PDF…', () => pickFile(toWorld(W / 2 - 200, H / 4)), 'I, Ctrl+V'),
      ACCOUNTS ? item('Из Материалов…', () => mat.open()) : null,
      el('div', { class: 'mh' }, 'Сохранить'),
      item('Урок в файл (.doska)', exportLesson, 'Ctrl+S'),
      item('Урок из файла — на новый лист…', importLesson, 'Ctrl+O'),
      item('Лист картинкой (PNG)', exportPng),
      item('Все листы в PDF', exportPdf),
      el('div', { class: 'mh' }, 'Лист'),
      ACCOUNTS ? item(el('span', { class: 'mi-l' }, 'История доски', proTag()), () => hist.open()) : null,
      ACCOUNTS ? item(el('span', { class: 'mi-l' }, 'Сохранить как шаблон…', proTag()), saveAsTemplate) : null,
      item('Показать всё на листе', fitContent, 'Shift+1'),
      item('Удалить этот лист', () => deletePage(S.page)),
      el('div', { class: 'mh' }, 'Панель инструментов'),
      el('div', { class: 'row' }, ...[['top', 'Сверху'], ['bottom', 'Снизу'], ['left', 'Слева'], ['right', 'Справа']].map(([id, label]) =>
        el('button', { class: 'chip' + ((prefs.barPos || 'top') === id ? ' on' : ''), onclick: () => { prefs.barPos = id; savePrefs(); closePopovers(); renderToolbar(); invalidate(false); } }, label))),
      item('Кнопки на панели…', () => { closePopovers(); barSettings(); }),
      el('div', { class: 'mh' }, 'Прочее'),
      item('Горячие клавиши и подсказки', showHelp, '?'),
    ]);
  }
  // Настройка кнопок: перетащить строку — поменять порядок, глаз — показать/спрятать кнопку
  function barSettings() {
    let ord = barOrder().slice(); const hidden = new Set(prefs.barHidden || []);
    const nameOf = (b) => b === '|' ? 'Разделитель' : b === '@shapes' ? 'Фигуры' : toolDef(b)?.name || b;
    const iconOf = (b) => b === '|' ? '' : b === '@shapes' ? iconHtml(prefs.last_shapes && toolDef(prefs.last_shapes) ? prefs.last_shapes : 'line') : iconHtml(b);
    const list = el('div', { class: 'bs-list' });
    const apply = () => { prefs.barOrder = ord.slice(); prefs.barHidden = [...hidden]; savePrefs(); renderToolbar(); invalidate(false); };
    const paint = () => {
      list.innerHTML = '';
      ord.forEach((b, i) => {
        const off = b !== '|' && hidden.has(b);
        const row = el('div', { class: 'bs-row' + (b === '|' ? ' sep-row' : '') + (off ? ' off' : ''), 'data-i': i },
          el('span', { class: 'bs-grip', title: 'Перетащите, чтобы поменять место' }, '⋮⋮'),
          b === '|' ? el('span', { class: 'bs-sepline' }) : el('span', { class: 'ic', html: iconOf(b) }),
          el('span', { class: 'bs-name' }, nameOf(b)),
          b === '|' ? null : el('button', { class: 'bs-eye' + (off ? ' off' : ''), title: off ? 'Показать на панели' : 'Спрятать с панели',
            onclick: () => { if (off) hidden.delete(b); else { if (ord.filter((x) => x !== '|' && !hidden.has(x)).length <= 1) return; hidden.add(b); } apply(); paint(); } },
            el('span', { class: 'ic', html: ICONS.eye })));
        row.addEventListener('pointerdown', (e) => {
          if (e.target.closest('.bs-eye') || (e.pointerType === 'pen' && !e.target.closest('.bs-grip'))) return;
          e.preventDefault(); row.setPointerCapture(e.pointerId);
          const rows = [...list.children], h = row.getBoundingClientRect().height + 4, y0 = e.clientY;
          let at = i; row.classList.add('drag');
          const mv = (ev) => {
            const dy = ev.clientY - y0; row.style.transform = `translateY(${dy}px)`;
            at = clamp(i + Math.round(dy / h), 0, ord.length - 1);
            rows.forEach((r, k) => { if (r === row) return; const shift = (k > i && k <= at) ? -h : (k < i && k >= at) ? h : 0; r.style.transform = shift ? `translateY(${shift}px)` : ''; });
          };
          const up = () => {
            row.removeEventListener('pointermove', mv); row.removeEventListener('pointerup', up); row.removeEventListener('pointercancel', up);
            if (at !== i) { const [x] = ord.splice(i, 1); ord.splice(at, 0, x); apply(); }
            paint();
          };
          row.addEventListener('pointermove', mv); row.addEventListener('pointerup', up); row.addEventListener('pointercancel', up);
        });
        list.append(row);
      });
    };
    paint();
    const reset = el('button', { class: 'btn', onclick: () => { ord = BAR_DEFAULT.slice(); hidden.clear(); delete prefs.barOrder; delete prefs.barHidden; savePrefs(); renderToolbar(); paint(); } }, 'Как было');
    const d = modal('Кнопки на панели', el('div', { class: 'bs' }, list, el('div', { class: 'bs-foot' }, reset, el('button', { class: 'btn primary', onclick: () => d.close() }, 'Готово'))));
    d.m.querySelector('.dialog').classList.add('bs-dialog');
  }

  // правый верх: статус связи, ссылка, слежение, материалы, выход (полный экран убран: есть F11, а кнопка мешала лаконичности)
  const statusBtn = el('button', { class: 'status', onclick: () => showConnect() });
  const followBtn = el('button', { class: 'tbtn', title: 'Смотреть туда же, куда собеседник — Shift+F', onclick: () => toggleFollow() }, icon('eye'));
  const summonBtn = el('button', { class: 'tbtn', title: 'Позвать собеседника к себе — Shift+S', onclick: () => summon() }, icon('summon'));
  const zoomBtn = el('button', { class: 'zoom', title: 'Показать всё (Shift+1)', onclick: fitContent });
  const exitBtn = el('button', { class: 'tbtn', 'aria-label': 'К списку досок', title: 'К списку досок (всё уже сохранено)', onclick: () => { location.hash = fullHome ? 'boards' : 'home'; } }, icon('exit'));
  // Ссылка для собеседника: одна кнопка — ссылка на эту доску уже в буфере, остаётся вставить в мессенджер
  const localPreview = !SERVER && ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  const shareLink = () => !localPreview && location.protocol.startsWith('http') ? location.origin + location.pathname + '#r=' + room : null;
  const shareBtn = el('button', { class: 'tbtn', title: localPreview ? 'Подключение к локальной демке' : 'Скопировать ссылку на доску для собеседника', onclick: () => {
    const l = shareLink();
    if (!l) { showConnect(); return; }
    navigator.clipboard.writeText(l).then(() => toast('Ссылка скопирована'), () => uiDialog({ title: 'Ссылка на доску', text: 'Скопируйте вручную: выделите и нажмите Ctrl+C.', readonlyText: l, ok: 'Закрыть', cancel: null }));
  } }, icon('link'));
  const matBtn = el('button', { class: 'tbtn', title: 'Материалы. Картинки, PDF и заготовки по папкам', onclick: () => mat.toggle() }, icon('folder'), el('span', { class: 'tlock', html: ICONS.lock }));
  const paintMatBtn = () => matBtn.classList.toggle('pro-locked', ACCOUNTS && !isPro());
  paintMatBtn(); onAccount(paintMatBtn);
  topRight.append(...[statusBtn, shareBtn, followBtn, ACCOUNTS ? matBtn : null, exitBtn].filter(Boolean));
  // Заготовка из Материалов: те же объекты, что были выделены, — по центру точки
  function insertClip(arr, at) {
    if (!arr?.length) return;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const it of arr) { const w = worldBox({ ...it }); b = [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])]; }
    const dx = at[0] - (b[0] + b[2]) / 2, dy = at[1] - (b[1] + b[3]) / 2;
    const ids = []; let z = zTop(S.page);
    act(() => { for (const it of arr) { const id = uid(); ids.push(id); addItem({ ...it, id, page: S.page, z: z++, x: it.x + dx, y: it.y + dy }); } });
    setTool('select', { noToggle: true }); S.sel = new Set(ids); invalidate();
  }
  const selectionData = () => [...S.sel].map((id) => items.get(id)).filter(Boolean).sort((a, b) => a.z - b.z)
    .map(({ _pts, _path, _lb, _tm, _rc, id, page, z, ...r }) => JSON.parse(JSON.stringify(r)));
  function clipThumb(arr) {
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const it of arr) { const w = worldBox({ ...it }); b = [Math.min(b[0], w[0]), Math.min(b[1], w[1]), Math.max(b[2], w[2]), Math.max(b[3], w[3])]; }
    const pad = 16, bw = b[2] - b[0] + pad * 2, bh = b[3] - b[1] + pad * 2, k = Math.min(2, 320 / Math.max(bw, bh));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bw * k)); c.height = Math.max(1, Math.round(bh * k));
    const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
    cx.setTransform(k, 0, 0, k, (pad - b[0]) * k, (pad - b[1]) * k);
    for (const it of arr) { try { drawItem(cx, { ...it }, null, k); } catch {} }
    let t = c.toDataURL('image/webp', 0.85); if (!t.startsWith('data:image/webp')) t = c.toDataURL('image/png');
    return t;
  }
  mat = materialsPanel({
    insertFile: (f, at) => insertFile(f, at, true),
    insertClip,
    centerAt: () => toWorld((mat && mat.isOpen() ? W - 370 : W) / 2, H / 2),
    toWorld,
    selection: selectionData,
    clipThumb,
    toast: (m) => toast(m),
    ask: ({ title, text, value = '', placeholder = '', maxlength = 60, ok = 'Готово' }) => uiDialog({ title, text, input: true, value, placeholder, maxlength, ok }),
    confirm: (o) => uiDialog(o).then(Boolean),
    onToggle: (on) => { matBtn.classList.toggle('on', on); if (on) placeMat(); },
  });
  // Панель Материалов — справа, между верхними кнопками и масштабом, не заходя на панель инструментов
  function placeMat() {
    if (!mat || !mat.isOpen()) return;
    const pe = mat.el, PW = Math.min(350, W - 20);
    if (W <= 600) { pe.style.cssText = ''; return; }
    const tr = topRight.getBoundingClientRect(), tb = toolbar.getBoundingClientRect(), zb = zoomBar.getBoundingClientRect();
    let top = tr.bottom + 8, bottom = H - zb.top + 8, right = 10;
    if (document.body.classList.contains('side-columns')) { top = tb.bottom + 8; right = W - tr.left + 8; }
    const overlapsX = tb.right > W - right - PW && tb.left < W - right;
    if (overlapsX && !toolbar.classList.contains('vert')) {
      if (tb.top < H / 2) top = Math.max(top, tb.bottom + 8); else bottom = Math.max(bottom, H - tb.top + 8);
    } else if (overlapsX) right = W - tb.left + 8;
    pe.style.top = Math.round(top) + 'px'; pe.style.bottom = Math.round(bottom) + 'px'; pe.style.right = Math.round(right) + 'px';
  }
  window.addEventListener('resize', () => requestAnimationFrame(placeMat));
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !mat || !mat.isOpen() || document.querySelector('.modal, .am-back:not(.out), .mat-menu, .selection-more')) return;
    e.preventDefault(); e.stopImmediatePropagation(); mat.close();
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (!mat || !mat.isOpen()) return;
    const t = e.target;
    if (mat.el.contains(t) || matBtn.contains(t) || t.closest?.('.mat-menu, .modal, .am-back, .mat-ghost')) return;
    mat.close();
  }, true);
  // ---------- история доски ----------
  const plainItem = (it) => { const r = {}; for (const [k, v] of Object.entries(it)) if (!k.startsWith('_')) r[k] = v; return JSON.parse(JSON.stringify(r)); };
  function boardState() {
    const ps = pages(), ids = new Set(ps.map((p) => p.id));
    return { pages: ps.map((p) => ({ id: p.id, name: p.name, order: p.order })), items: [...items.values()].filter((it) => ids.has(it.page)).map(plainItem),
      meta: { title: yMeta.get('title') || '', bg: yMeta.get('bg') || 'grid' } };
  }
  var hist = versionHistory({
    room, doc, skipOrigin: idb, whenSynced: idb.whenSynced, currentPage: () => S.page, toast: (m) => toast(m, 3500),
    addSheet: (name, its) => { const nid = addPage(name, S.page); act(() => cloneItems(its, () => ({ page: nid }))); },
    secret: (it) => { if (it.type === 'shade') return false; const live = items.get(it.id); return !!live && hiddenByShade(live); },
    allowed: () => isPro(), openPro: () => openPro({ feature: 'history' }),
  });
  // ---------- шаблоны уроков ----------
  function saveAsTemplate() {
    requirePro('templates', async () => {
      const st = boardState(); if (!st.items.length) { toast('Доска пустая, сохранять нечего'); return; }
      const name = await uiDialog({ title: 'Сохранить как шаблон', text: 'Шаблон появится на главном экране рядом с кнопкой «Создать».', extra: whyInline('Зачем нужны шаблоны?', WHY_TPL), input: true, value: boardTitle() || 'Урок', maxlength: 40, ok: 'Сохранить' });
      if (!name) return;
      const first = st.pages.slice().sort((a, b) => a.order - b.order)[0];
      const its = st.items.filter((it) => it.page === first?.id);
      try { await saveTemplate(name.slice(0, 40), st, its.length ? clipThumb(its) : ''); }
      catch (e) { toast(e.status === 413 ? 'Шаблон слишком большой или место в облаке закончилось' : e.status === 402 ? 'Сохранять шаблоны можно с подпиской Про' : e.message || 'Не получилось сохранить шаблон', 4000); return; }
      toast('Шаблон сохранён', 3000);
    });
  }
  // «Что нового»: окно со списком изменений. Кнопка сбоку видна сутки после выхода версии.
  function showRelease(rel = releaseFor(ACCOUNTS), pending = false) {
    const body = el('div', { class: 'rel' },
      el('div', { class: 'rel-sub' }, rel.title),
      ...rel.sections.map(([h, list]) => el('div', { class: 'rel-sec' }, el('div', { class: 'rel-h' }, h), el('ul', {}, ...list.map((t) => el('li', {}, t))))),
      pending ? el('div', { class: 'rel-foot' }, el('button', { class: 'btn primary', onclick: () => location.reload() }, 'Обновить')) : null);
    const d = modal('Что нового', body); d.m.querySelector('.dialog').classList.add('rel-dialog');
  }
  const relAt = (() => { const m = /^(\d{4})\.(\d\d)\.(\d\d)-(\d\d)(\d\d)(\d\d)$/.exec(__VERSION__); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0; })();
  void relAt;
  var whatsNew = el('button', { class: 'bar whatsnew', onclick: () => showRelease() }, el('span', { class: 'wn-dot' }), 'Что нового?');
  // кнопка «Что нового?» постоянно не висит: она есть только в окне с предложением обновиться
  // Новая версия на сайте: тихо проверяем раз в несколько минут и при возврате на вкладку
  if (location.protocol.startsWith('http')) {
    let shown = false;
    const check = async () => {
      if (shown || document.hidden) return;
      try {
        const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return;
        const { v, notes } = await r.json();
        if (v && v !== __VERSION__) {
          shown = true;
          document.body.append(el('div', { class: 'bar newver' }, el('span', {}, 'Доступна новая версия'),
            notes ? el('button', { class: 'btn small', onclick: () => showRelease(notes, true) }, 'Что нового?') : null,
            el('button', { class: 'btn primary small', onclick: () => location.reload() }, 'Обновить')));
        }
      } catch {}
    };
    setTimeout(check, 15000); setInterval(check, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
  // Масштаб — снизу справа. Шаг как у Ctrl + колесо, от центра экрана.
  // ровные значения из списка ZSTEPS: 2, 3, 4, 5, 6, 8, 10, 12, 15, 20 … 50, 60 … 400, 425 … 1200
  function zoomStep(d, x = W / 2, y = H / 2) {
    const pc = S.view.z * 100;
    const next = d > 0 ? (ZSTEPS.find((v) => v > pc + 1e-6) ?? ZSTEPS[ZSTEPS.length - 1]) : ([...ZSTEPS].reverse().find((v) => v < pc - 1e-6) ?? Math.min(pc, ZSTEPS[0]));
    zoomAt(x, y, next / 100 / S.view.z);
  }
  // Кнопка масштаба: нажатие — шаг 10%, удержание — масштаб меняется сам, всё быстрее и быстрее
  function holdZoom(btn, d) {
    let raf = 0, timer = 0, t0 = 0, last = 0;
    const stop = () => { clearTimeout(timer); cancelAnimationFrame(raf); raf = timer = 0; };
    const tick = (t) => {
      const dt = Math.min(0.05, (t - last) / 1000); last = t;
      const speed = Math.min(1.7, 0.35 + 0.9 * ((t - t0) / 1000)); // во сколько раз (по логарифму) за секунду: сначала медленно, потом быстрее
      const z = S.view.z, nz = clamp(z * Math.exp(d * speed * dt), Math.min(ZMIN, z), ZMAX);
      if (nz === z) { stop(); return; }
      zoomAt(W / 2, H / 2, nz / z);
      raf = requestAnimationFrame(tick);
    };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); btn.setPointerCapture(e.pointerId); stop(); zoomStep(d);
      timer = setTimeout(() => { t0 = last = performance.now(); raf = requestAnimationFrame(tick); }, 380);
      const up = () => { stop(); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true); removeEventListener('blur', up); };
      addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true); addEventListener('blur', up);
    });
    for (const event of ['contextmenu', 'selectstart', 'dragstart']) btn.addEventListener(event, (e) => e.preventDefault());
    btn.addEventListener('click', (e) => { if (e.detail === 0) zoomStep(d); }); // с клавиатуры (Enter, пробел)
    return btn;
  }
  topLeft.append(
    el('div', { class: 'sep' }),
    el('button', { class: 'tbtn', title: 'Отменить своё действие — Ctrl+Z', onclick: doUndo }, icon('undo')),
    el('button', { class: 'tbtn', title: 'Вернуть — Ctrl+Shift+Z или Ctrl+Y', onclick: doRedo }, icon('redo'))
  );
  // Снизу справа — масштаб
  const zoomBar = el('div', { class: 'bar zoombar' },
    holdZoom(el('button', { class: 'tbtn', title: 'Отдалить (Ctrl −). Зажмите, чтобы отдалять плавно' }, icon('minus')), -1),
    zoomBtn,
    holdZoom(el('button', { class: 'tbtn', title: 'Приблизить (Ctrl +). Зажмите, чтобы приближать плавно' }, icon('plus')), 1));
  document.body.append(zoomBar);
  function renderZoom() { const pc = S.view.z * 100; zoomBtn.textContent = (pc >= 9.95 ? String(Math.round(pc)) : String(Math.round(pc * 10) / 10).replace('.', ',')) + '%'; }
  const BAR_LIFT = 30;
  // Панель: сверху (по умолчанию), снизу или справа — выбирается в меню
  // «Что нового» — справа сверху, под кнопкой выхода; если там панель инструментов — рядом с ней, не поверх
  function placeWhatsNew() {
    if (!whatsNew || !whatsNew.isConnected) return; // var: может вызваться раньше, чем кнопка создана
    const tr = topRight.getBoundingClientRect(), tb = toolbar.getBoundingClientRect(), wn = whatsNew.getBoundingClientRect();
    let right = 10, top = tr.bottom + 8;
    const hit = () => { const l = W - right - wn.width, rr = W - right; return !(rr <= tb.left || l >= tb.right || top + wn.height <= tb.top || top >= tb.bottom); };
    if (hit()) { if (toolbar.classList.contains('vert')) right = W - tb.left + 8; else top = tb.bottom + 8; }
    whatsNew.style.right = Math.round(right) + 'px'; whatsNew.style.top = Math.round(top) + 'px';
  }
  function layoutBars() {
    queueMicrotask(placeWhatsNew); queueMicrotask(() => { if (typeof placeMat === 'function') placeMat(); });
    const pos = prefs.barPos || 'top';
    toolbar.classList.toggle('vert', pos === 'right' || pos === 'left');
    document.body.dataset.bar = pos;
    const sideColumns = pos === 'top' && (prefs.panelScale >= 105 || W <= 720);
    document.body.classList.toggle('side-columns', sideColumns);
    toolbar.style.right = ''; toolbar.style.bottom = '';
    toolbar.style.width = '';
    const rightEdge = topRight.getBoundingClientRect().left - 8;
    const leftBudget = rightEdge - topLeft.offsetLeft;
    // Many sheets scroll inside the left panel instead of consuming the tool strip.
    const sheetPanelBudget = Math.min(480, Math.max(268 * prefs.panelScale / 100, (W - 1440) / 2 + 268));
    topLeft.classList.toggle('compact-title', pos === 'top' && !sideColumns && sheetPanelBudget < 380);
    topLeft.style.maxWidth = Math.max(0, pos === 'top' && !sideColumns ? Math.min(leftBudget, sheetPanelBudget) : leftBudget) + 'px';
    const belowHeader = Math.ceil(Math.max(topLeft.getBoundingClientRect().bottom, topRight.getBoundingClientRect().bottom)) + 8;
    let bottomUsed = 0;
    if (pos === 'top') {
      toolbar.style.maxHeight = '';
      // Reserve identical margins on both sides. Sheet names and counts can
      // change inside the left margin without shifting the individual tools.
      const start = Math.max(W - rightEdge, topLeft.offsetLeft + (sideColumns ? topLeft.offsetWidth : sheetPanelBudget) + 8);
      toolbar.style.width = Math.max(0, W - 2 * start) + 'px';
      toolbar.classList.remove('fold-colors');
      toolbar.classList.toggle('fold-colors', toolbar.scrollWidth > toolbar.clientWidth + 1);
      toolbar.style.left = start + 'px';
      toolbar.style.top = topLeft.offsetTop + 'px';
      toasts.style.top = toolbar.getBoundingClientRect().bottom + 8 + 'px';
    } else if (pos === 'right' || pos === 'left') {
      const top = belowHeader, avail = H - top - 10;
      toolbar.style.maxHeight = avail + 'px';
      const th = toolbar.offsetHeight;
      toolbar.style.left = (pos === 'right' ? W - toolbar.offsetWidth - 10 : 10) + 'px';
      toolbar.style.top = Math.round(top + Math.max(0, (avail - th) / 2)) + 'px';
      toasts.style.top = '62px';
    } else {
      toolbar.style.maxHeight = '';
      // При пересечении с масштабом поднимается масштаб, а не сдвигаются инструменты.
      toolbar.style.left = Math.round((W - toolbar.offsetWidth) / 2) + 'px';
      toolbar.style.top = H - toolbar.offsetHeight - BAR_LIFT + 'px';
      toasts.style.top = belowHeader + 'px';
      bottomUsed = toolbar.offsetHeight + BAR_LIFT;
    }
    // масштаб и строка «новая версия» не должны наезжать на нижнюю панель
    const tb = toolbar.getBoundingClientRect();
    const zoomHit = pos === 'bottom' && tb.right > W - 10 - (zoomBar.offsetWidth || 170) - 6;
    document.body.style.setProperty('--bar-bottom', (pos === 'bottom' ? bottomUsed + 8 : 12) + 'px');
    document.body.style.setProperty('--zoom-bottom', (zoomHit ? bottomUsed + 8 : pos === 'bottom' ? BAR_LIFT : 28) + 'px');
    document.body.style.setProperty('--zoom-right', (pos === 'right' ? W - tb.left + 8 : 10) + 'px');
  }
  { const ro = new ResizeObserver(() => { layoutBars(); if (!toolbar.userScrolled) centerCore(); });
    ro.observe(document.body); ro.observe(topLeft); ro.observe(topRight); } // поменялась ширина плашки (название, листы) — панель снова посередине между ними
  function renderStatus(st = hub.status()) {
    const peer = st.peers[0];
    let cls = 'gray', text = 'Нет подключения';
    const age = Date.now() - (st.startedAt || Date.now());
    const names=st.peers.filter(p=>p.delayed).map(p=>p.name).join(', ');
    if (st.delayed) { cls = 'yellow'; text = st.peers.some(p=>p.delayed && !p.checking) ? 'Задержка передачи · '+names : 'Проверяем связь · '+names; }
    else if (peer) { cls = 'green'; text = 'Подключено: ' + peer.name; }
    else if (!st.online) { cls = 'gray'; text = 'Офлайн'; }
    else if (st.peerState === 'waiting' || st.nostrOpen > 0 || st.relayOpen) { cls = 'yellow'; text = 'Ожидание подключения'; }
    else if (age < 15000) { cls = 'yellow'; text = 'Подключение…'; }
    else { cls = 'red'; text = 'Сервер недоступен'; }
    if (statusBtn.className !== 'status '+cls) {
      statusBtn.className='status '+cls;
      hub.record('indicator',null,{color:cls});
    }
    if (!statusBtn.firstChild) statusBtn.append(el('span',{class:'led'}));
    statusBtn.title = text; statusBtn.setAttribute('aria-label', text);
    if (connectionDetails?.isConnected) updateConnections(st);
    else connectionDetails=null;
    followBtn.classList.toggle('on', !!S.follow);
    followBtn.setAttribute('aria-pressed', String(!!S.follow));
    followBtn.disabled = !peer; summonBtn.disabled = !peer;
  }
  hub.on('status', (st) => {
    const had = renderStatus.lastPeers || 0; renderStatus.lastPeers = st.peers.length;
    if (st.peers.length > had) sendView();
    renderStatus(st);
  });
  function toggleFollow() {
    const peer = hub.status().peers[0];
    if (!peer) return;
    S.follow = S.follow ? null : peer.id;
    if (S.follow) { const p = peersById.get(peer.id); if (p?.view) goToPeer(p.view); }
    renderStatus();
  }
  function summon() {
    const peer = hub.status().peers[0]; if (!peer) return;
    hub.broadcast({ t: 'summon', name: me.name, view: viewMsg() });
  }

  // ---------- модальные окна ----------
  function modal(title, content) {
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    const close = () => { m.remove(); window.removeEventListener('keydown', onKey, true); };
    window.addEventListener('keydown', onKey, true);
    const m = el('div', { class: 'modal', onpointerdown: (e) => { if (e.target === m) close(); } },
      el('div', { class: 'panel dialog' }, el('div', { class: 'dialog-h' }, el('b', {}, title), el('button', { class: 'x', onclick: close }, '×')), content));
    m.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(m);
    return { close, m };
  }
  function updateConnections(st) {
    connectionDetails.replaceChildren(...st.peers.map(p=>{
      const via=p.primary==='relay'?'через сервер':'через WebRTC';
      const state=p.checking?'проверяем связь':p.delayed?'задержка передачи':'на связи';
      return el('div',{},p.name+' · '+state+' · '+via);
    }));
    if (!st.peers.length) connectionDetails.textContent='Ожидаем подключения собеседника';
  }
  function showConnect() {
    const st = hub.status();
    connectionDetails=el('div',{class:'small'});
    updateConnections(st);
    const link = shareLink();
    const copy = (txt, msg) => navigator.clipboard.writeText(txt).then(() => toast(msg), () => uiDialog({ title: 'Скопируйте вручную', text: 'Браузер не разрешил автоматическое копирование. Выделите текст и нажмите Ctrl+C.', readonlyText: txt, ok: 'Закрыть', cancel: null }));
    const nameIn = el('input', { class: 'inp', value: prefs.name, maxlength: 30 });
    nameIn.addEventListener('change', () => { prefs.name = nameIn.value.trim(); savePrefs(); hub.broadcast(hub.helloMsg()); });
    // ручное подключение
    const mc = new ManualConnect(hub);
    const out = el('textarea', { class: 'inp mono small', rows: 3, readonly: true, placeholder: 'Здесь появится код' });
    const inp = el('textarea', { class: 'inp mono small', rows: 3, placeholder: 'Код собеседника' });
    const mmsg = el('div', { class: 'small muted' });
    const step = (f) => async () => { try { mmsg.textContent = 'Секунду…'; await f(); } catch (e) { mmsg.textContent = 'Ошибка: ' + (e.message || e); } };
    const manual = el('details', { class: 'manual' }, el('summary', {}, 'Не подключается? Ручной режим без серверов'),
      el('p', { class: 'small muted' }, 'Работает, даже если сервер знакомства недоступен. Коды пересылаете друг другу в Telegram.'),
      el('div', { class: 'row' },
        el('button', { class: 'btn', onclick: step(async () => { out.value = await mc.createOffer(); mmsg.textContent = 'Отправьте этот код собеседнику и вставьте ниже его ответный код'; }) }, '1. Я начинаю: создать код'),
        el('button', { class: 'btn', onclick: step(async () => {
          const v = inp.value.trim();
          if (v[0] === 'A') { out.value = await mc.acceptOffer(v); mmsg.textContent = 'Отправьте этот ответный код собеседнику'; }
          else if (v[0] === 'B') { await mc.acceptAnswer(v); mmsg.textContent = 'Подключаемся… через пару секунд статус станет зелёным'; }
          else mmsg.textContent = 'Код должен начинаться с A или B';
        }) }, '2. Применить код собеседника')),
      el('div', { class: 'small muted' }, 'Мой код:'), out, el('button', { class: 'btn small', onclick: () => copy(out.value, 'Код скопирован') }, 'Копировать мой код'),
      el('div', { class: 'small muted' }, 'Код собеседника:'), inp, mmsg);
    modal('Подключение', [
      el('div', { class: 'small muted' }, localPreview
        ? 'Эта демка работает на вашем компьютере. Для урока с другого устройства откройте lodl.ru и отправьте ссылку оттуда. Содержимое демки на сайт не переносится.'
        : 'Отправьте этот код собеседнику: он открывает такой же файл доски и подключается по коду.'),
      el('div', { class: 'code' }, room.toUpperCase()),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', onclick: () => copy(room, 'Код скопирован') }, 'Копировать код'),
        link ? el('button', { class: 'btn', onclick: () => copy(link, 'Ссылка скопирована') }, 'Копировать ссылку') : null),
      connectionDetails,
      // о серверах пишем, только когда со связью беда, и без технических названий
      (st.peerState === 'waiting' || st.peerState === 'connected' || st.nostrOpen > 0 || st.relayOpen || st.peers.length) ? null
        : el('div', { class: 'small muted' }, st.peerState === 'connecting' ? 'Подключаюсь к серверу…' : 'Нет связи с сервером. Проверьте интернет или подключитесь вручную, это описано ниже.'),
      el('label', {}, 'Ваше имя', nameIn),
      manual,
    ]);
  }
  function showSettings() {
    let recBtn = null, dlg = null; const closeModalForRec = () => dlg && dlg.close();
    const pad = el('canvas', { class: 'pad', width: 560, height: 160 });
    const readout = el('div', { class: 'small mono' }, 'Проведи пером по полю ниже');
    const gamma = el('input', { type: 'range', min: 0.3, max: 1.8, step: 0.05, value: prefs.gamma });
    const thin = el('input', { type: 'range', min: 0, max: 0.8, step: 0.05, value: prefs.thin });
    const steadyIn = el('input', { type: 'range', min: 0, max: 1.2, step: 0.05, value: prefs.steady });
    steadyIn.oninput = () => { prefs.steady = +steadyIn.value; savePrefs(); };
    const wheel = el('select', { class: 'inp' }, [['scroll', 'Колесо — вверх/вниз, Shift+колесо — влево/вправо, Ctrl+колесо — масштаб'], ['zoom', 'Колесо мыши — масштаб (как в Miro)']].map(([v, t]) => el('option', { value: v, selected: prefs.wheel === v }, t)));
    gamma.oninput = () => { prefs.gamma = +gamma.value; savePrefs(); };
    thin.oninput = () => { prefs.thin = +thin.value; savePrefs(); };
    wheel.onchange = () => { prefs.wheel = wheel.value; savePrefs(); };
    const pc = pad.getContext('2d'); let sbp = null, padReal = false;
    const draw = () => {
      pc.clearRect(0, 0, pad.width, pad.height);
      if (sbp) { pc.fillStyle = '#1e1e1e'; pc.fill(outlinePath(sbp.live(), strokeOptions({ size: 4, v: 2, thin: padReal ? prefs.thin : 0 }, true))); }
    };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault(); pad.setPointerCapture(e.pointerId); const r = pad.getBoundingClientRect(); const p = readPoint(e, e.pointerType);
      padReal = e.pointerType === 'pen' || (e.pressure > 0 && e.pressure !== 0.5);
      sbp = new StrokeBuilder({ x: e.clientX - r.left, y: e.clientY - r.top, p: p[2], t: e.timeStamp, device: e.pointerType === 'pen' ? 'pen' : 'mouse', steady: prefs.steady, zoom: () => 1 });
      draw();
    });
    pad.addEventListener('pointermove', (e) => {
      const r = pad.getBoundingClientRect();
      readout.textContent = `Устройство: ${({ pen: 'перо ✓', mouse: 'мышь', touch: 'палец' })[e.pointerType] || e.pointerType} · нажим: ${e.pressure.toFixed(3)} · после кривой: ${readPoint(e, e.pointerType)[2].toFixed(3)}${e.pointerType === 'mouse' && e.pressure === 0.5 ? ' · (нажим не передаётся — проверь Windows Ink)' : ''}`;
      if (sbp && e.buttons) { for (const ev of (e.getCoalescedEvents?.() || [e])) sbp.add(ev.clientX - r.left, ev.clientY - r.top, readPoint(ev, e.pointerType)[2], ev.timeStamp); draw(); }
    });
    pad.addEventListener('pointerup', () => { const keep = sbp; setTimeout(() => { if (sbp === keep) { sbp = null; draw(); } }, 1500); });
    dlg = modal('Настройки пера и мыши', [
      el('label', {}, 'Чувствительность пера (левее — лёгкое касание даёт более жирную линию)', gamma),
      el('label', {}, 'Насколько нажим меняет толщину (0 — всегда одинаковая)', thin),
      el('label', {}, 'Сглаживание линии', steadyIn),
      el('div', { class: 'row' }, recBtn = el('button', { class: 'btn small', onclick: () => {
        if (penRec) { stopPenRec(); return; }
        startPenRec(recBtn); recBtn.textContent = 'Остановить запись'; closeModalForRec?.();
      } }, penRec ? 'Остановить запись' : 'Записать перо'), el('span', { class: 'small muted' }, '20 секунд, сохранится файл')),
      el('label', {}, 'Колёсико', wheel),
      readout, pad,
      el('div', { class: 'small muted' }, 'Если точка не ставится при самом лёгком касании, сделайте мягче «Ощущение кончика» (Wacom → Tip Feel) или кривую давления в драйвере Huion/XP-Pen: порог касания решает драйвер, до браузера такие касания просто не доходят.'),
    ]);
  }
  function showHelp() {
    const rows = [
      ['Инструменты', ''],
      ...TOOLS.filter((t) => !t.sep && t.key && !t.hidden).map((t) => [t.name + (t.hint ? ` (${t.hint})` : ''), t.key]),
      ['Цвета 1–8, толщина', '1 … 8, [ ]'],
      ['Отменить своё / вернуть', 'Ctrl+Z / Ctrl+Shift+Z, Ctrl+Y'],
      ['Удалить выделенное', 'Delete'],
      ['Удалить текущий лист (если ничего не выделено)', 'Delete'],
      ['Копия перетаскиванием', 'Alt + тянуть'],
      ['Удлинить линию или вектор, не меняя наклон', 'тянуть конец вдоль линии'],
      ['Правильная форма (квадрат, окружность, равносторонний…)', 'Shift+R'],
      ['Копировать / вставить / дублировать', 'Ctrl+C / Ctrl+V / Ctrl+D'],
      ['Выделить всё на листе', 'Ctrl+A'],
      ['Закрепить / открепить', 'Shift+L'],
      ['Выделить закреплённое', 'Alt+клик'],
      ['Изменить текст/формулу/график', 'двойной клик или Enter'],
      ['Двигать доску', 'Пробел+тянуть, правая или средняя кнопка, кнопка пера'],
      ['Вставить изображение или PDF в выбранное место', 'правый щелчок по доске'],
      ['Быстрые инструменты и цвета', 'правый щелчок → «Быстрые инструменты» или кнопка пера по пустому месту'],
      ['Инструмент на время', 'удерживайте клавишу — после отпускания вернётся прежний'],
      ['Масштаб', 'Ctrl+колесо, Ctrl+= / Ctrl+-, Ctrl+0 — 100%'],
      ['Показать всё', 'Shift+1'],
      ['Листы: следующий / предыдущий / новый', 'PageDown / PageUp / Shift+N'],
      ['Смотреть за собеседником / позвать к себе', 'Shift+F / Shift+S'],
      ['Сохранить урок в файл', 'Ctrl+S'],
      ['Перо + Shift', 'прямая линия'],
      ['Обратный конец пера', 'ластик'],
    ];
    modal('Горячие клавиши', [
      el('table', { class: 'keys' }, rows.map(([a, b]) => b === '' ? el('tr', {}, el('th', { colspan: 2 }, a)) : el('tr', {}, el('td', {}, a), el('td', {}, el('kbd', {}, b))))),
      el('p', { class: 'small muted' }, 'Клавиши работают и в русской раскладке. Ctrl+Z отменяет только ваши действия — рисунки собеседника не пропадут.'),
    ]);
  }

  // ---------- запуск ----------
  resize(); renderToolbar(); updateCursor(); renderStatus(); renderZoom();
  // GoatCounter: без cookie и личных данных. Считаем открытие доски (код доски — зашифрованный).
  const GC_CODE = 'doska-mira';
  let gcReady = null;
  function countVisit() {
    if (!GC_CODE || standaloneDemo || location.protocol === 'file:') return;
    const send = () => {
      const h = [...room].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7).toString(36);
      try {
        window.goatcounter.count({ path: '/open', title: 'Открыли доску' });
        window.goatcounter.count({ path: 'board-' + h, title: 'Lodl', event: true });
      } catch {}
    };
    if (window.goatcounter?.count) { send(); return; }
    if (!gcReady) gcReady = new Promise((res) => {
      window.goatcounter = { no_onload: true };
      const sc = document.createElement('script'); sc.async = true; sc.src = 'https://gc.zgo.at/count.js';
      sc.dataset.goatcounter = 'https://' + GC_CODE + '.goatcounter.com/count';
      sc.onload = res; sc.onerror = () => res(); document.head.append(sc);
    });
    gcReady.then(() => { if (window.goatcounter?.count) send(); });
  }
  // если пользователь заходит впервые — подсказка про клавиши
  let started = false;
  const start = () => {
    if (started) return; started = true;
    for (const id of yItems.keys()) refreshItem(id);
    for (const [id, m] of [...yPages.entries()]) if (m.get('deletedAt') && Date.now() - m.get('deletedAt') > 15000) { m.set('deletedAt', 1); hardDeletePage(id); }
    // Зашли по ссылке на чужую доску впервые: свой «Лист 1» не заводим, а ждём листы собеседника.
    // Иначе два одинаковых первых листа спорят, и у одного пропадает название листа (а то и записи на нём не видны).
    const createdHere = LS.get('created:' + room, null); if (createdHere) localStorage.removeItem('doska:created:' + room);
    const waitPages = !yPages.size && !createdHere && !/[?&]nopeer\b/.test(location.search);
    const makeFirst = () => { ensureFirstPage(); if (!pages().length) doc.transact(() => { const m = new Y.Map(); m.set('name', 'Лист 1'); m.set('order', 1); yPages.set('p' + uid(), m); }, NOUNDO); };
    if (!waitPages) makeFirst();
    else setTimeout(() => { if (!pages().length) { makeFirst(); setPage(pages()[0].id, true); } }, 8000); // никого нет — тогда свой
    const pending = LS.get('pendingTitle:' + room, null);
    if (pending && !yMeta.get('title')) doc.transact(() => yMeta.set('title', pending), NOUNDO);
    if (pending) localStorage.removeItem('doska:pendingTitle:' + room);
    renderTitle(); layoutBars();
    const lp = LS.get('lastPage:' + room, null);
    if (pages().length) setPage(lp && pages().some((p) => p.id === lp) ? lp : pages()[0].id, true);
    else S.page = 'p1'; // лист появится, как только придут листы собеседника
    renderPages(); invalidate();
    hub.startTabs(room);
    if (!/[?&]nopeer\b/.test(location.search)) hub.startPeer(room);
    countVisit();
    window.__doska = { eraseR: () => eraseR(), remotePv, peersById, peerAct, goToPeer, solidSel: () => solidSel(), solidHit: (x, y) => { const so = solidSel(); return so ? solidHit(so, x, y) : 'nosel'; }, STATS, dbg: () => gesture && gesture.dbg && gesture.dbg(), doc, S, items, hub, setTool, act, addItem, pageItems, toWorld, toScreen, undo, selectionBox: () => selectionBox(), handles: () => handles(selectionBox()), Y, setPage, pages, viewByPage, hist: () => hist, mat: () => mat }; window.__MC = ManualConnect;
  };
  // Доска из шаблона: листы и объекты шаблона добавляются до того, как заведётся пустой «Лист 1»
  let tplLoading = !!LS.get('pendingTpl:' + room, null);
  async function applyTemplate() {
    const id = LS.get('pendingTpl:' + room, null); if (!id) return;
    localStorage.removeItem('doska:pendingTpl:' + room);
    try {
      const t = await loadTemplate(id); if (!t || yPages.size) return;
      doc.transact(() => {
        for (const p of t.state.pages) { const m = new Y.Map(); m.set('name', p.name); m.set('order', p.order); yPages.set(p.id, m); }
        for (const it of t.state.items) addItem(it);
        if (t.state.meta?.bg) yMeta.set('bg', t.state.meta.bg);
      }, NOUNDO);
    } catch (e) { console.warn('template', e); }
  }
  // доска в аккаунте: то, что рисовали на других устройствах, подтягивается, своё уходит на сервер
  let cloud = null;
  const cloudOn = () => {
    if (!SERVER || !account() || cloud) return;
    cloud = boardSync(room, doc, { skip: [idb], onState: (_,error) => {
      if (error?.status === 413) toast('Доска слишком большая для сохранения в аккаунте. Начните новую доску.',7000);
      if (error?.status === 401) toast('Для сохранения в аккаунте войдите снова. Занятие можно продолжить.',7000);
    } });
  };
  onAccount(() => { if (account()) cloudOn(); else if (cloud) { cloud.stop(); cloud = null; } });
  idb.whenSynced.then(async () => { await applyTemplate(); tplLoading = false; start(); cloudOn(); });
  setTimeout(() => { if (!tplLoading) start(); }, 3000); // если IndexedDB недоступна — всё равно запускаемся
}
