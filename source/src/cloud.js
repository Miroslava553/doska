// Связь с сервером Lodl: запросы к API, доски в аккаунте, облако Материалов и шаблонов.
// SERVER = true в сборке для сайта на своём домене. В тестовом файле сервера нет, и всё хранится в браузере.
import * as Y from 'yjs';

export const SERVER = typeof __SERVER__ !== 'undefined' ? __SERVER__ : false;

export class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data || {}; } }
// Запрос к серверу. Заголовок X-Lodl защищает от запросов с чужих сайтов.
export async function api(method, path, body, { raw = false, keepalive = false, timeout = 30000 } = {}) {
  const bin = body instanceof Uint8Array || body instanceof Blob || body instanceof ArrayBuffer;
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch('/api' + path, {
      method, credentials: 'same-origin', keepalive, signal: ctl.signal,
      headers: { ...(method !== 'GET' ? { 'X-Lodl': '1' } : {}), ...(body != null && !bin ? { 'Content-Type': 'application/json' } : {}), ...(body instanceof Blob && body.type ? { 'Content-Type': body.type } : {}) },
      body: body == null ? undefined : bin ? body : JSON.stringify(body),
    });
  } catch (e) { throw new ApiError(navigator.onLine === false ? 'Нет интернета. Проверьте подключение и попробуйте ещё раз.' : 'Сервер не ответил. Попробуйте ещё раз через минуту.', 0); }
  finally { clearTimeout(tm); }
  if (raw && r.ok) return r;
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json().catch(() => ({})) : {};
  if (!r.ok) throw new ApiError(data.error || 'Что-то пошло не так. Попробуйте ещё раз.', r.status, data);
  return data;
}

// An open/title update carries no placement, even from a tab with an old cache.
export const pushBoard = (r, reopen = false) => api('PUT', '/kv/boards/' + r.room, {
  title: (r.title || '').slice(0, 60), t: r.t || Date.now(), reopen
});

// ---------- содержимое доски в аккаунте ----------
// При открытии подтягиваем с сервера то, что рисовали на других устройствах, и отправляем своё.
// Дальше изменения уходят пачками раз в несколько секунд и при закрытии вкладки.
export function boardSync(room, doc, { skip = [], onState } = {}) {
  const CLOUD = 'cloud';
  let pending = [], timer = 0, alive = true, busy = false, ready = false, failed = 0, lastSave = 0;
  const flush = async (keepalive = false) => {
    clearTimeout(timer); timer = 0;
    if (!ready || busy || !pending.length) return;
    const u = pending.length === 1 ? pending[0] : Y.mergeUpdates(pending); const sent = pending; pending = [];
    if (keepalive && u.length > 60000) { pending = sent; schedule(); return; }
    busy = true;
    lastSave = Date.now();
    try { await api('POST', '/board/' + room, u, { keepalive }); failed = 0; onState?.('ok'); }
    catch (e) {
      pending = sent.concat(pending); failed++;
      if (e.status === 413 || e.status === 401) {
        // The same rejected upload can consume the whole uplink. Local
        // persistence continues and the next boardSync computes a fresh diff.
        ready = false;
        doc.off('update', onUpd);
      } else schedule(Math.min(60000, 3000 * 2 ** failed));
      if (alive) onState?.('error', e);
    } finally { busy = false; if (ready && pending.length && !timer) schedule(); }
  };
  // 600 saves/hour per account. Keep the first save quick, coalesce continuous
  // writing, and still flush immediately when leaving. Live ink bypasses this.
  const schedule = (ms = 2500) => {
    if (!timer && alive) timer = setTimeout(() => flush(), Math.max(ms, 7000-Math.max(0,Date.now()-lastSave)));
  };
  const onUpd = (u, origin) => {
    if (!ready || origin === CLOUD || skip.includes(origin)) return;
    pending.push(u);
    if (!busy) schedule();
  };
  doc.on('update', onUpd);
  const start = async () => {
    if (!alive) return;
    try {
      const r = await api('GET', '/board/' + room, null, { raw: true });
      const buf = new Uint8Array(await r.arrayBuffer());
      if (!alive) return;
      if (buf.length) Y.applyUpdate(doc, buf, CLOUD);
      // своё, чего нет на сервере
      const diff = Y.encodeStateAsUpdate(doc, buf.length ? Y.encodeStateVectorFromUpdate(buf) : undefined);
      ready = true; pending = []; // всё, что успело накопиться, уже входит в diff
      if (diff.length > 2) { pending.push(diff); await flush(); }
      else onState?.('ok');
    } catch (e) { if (alive) { onState?.('error', e); if (e.status !== 401) setTimeout(start, 15000); } }
  };
  const bye = () => flush(true);
  const visibility = () => { if (document.visibilityState === 'hidden') bye(); };
  addEventListener('pagehide', bye);
  document.addEventListener('visibilitychange', visibility);
  start();
  return { flush, stop() { alive = false; flush(true); doc.off('update', onUpd); removeEventListener('pagehide', bye); document.removeEventListener('visibilitychange',visibility); }, pending: () => pending.length };
}

// ---------- облако Материалов и шаблонов ----------
// Записи лежат в /kv/<раздел>, файлы — в /blob. Скачанные файлы держим в памяти, чтобы не качать дважды.
const blobCache = new Map();
export const cloudStore = {
  list: (coll) => api('GET', '/kv/' + coll),
  put: (coll, rec) => api('PUT', '/kv/' + coll + '/' + rec.id, rec),
  del: (coll, id) => api('DELETE', '/kv/' + coll + '/' + id),
  putBlob: async (id, blob) => { await api('PUT', '/blob/' + id, blob, { timeout: 10 * 60000 }); blobCache.set(id, blob); },
  getBlob: async (id) => {
    if (blobCache.has(id)) return blobCache.get(id);
    const r = await api('GET', '/blob/' + id, null, { raw: true, timeout: 5 * 60000 });
    const b = await r.blob(); blobCache.set(id, b); return b;
  },
  delBlob: (id) => { blobCache.delete(id); return api('DELETE', '/blob/' + id).catch(() => {}); },
};
