// Синхронизация: Yjs-документ + «эфемерные» сообщения (курсоры, рисуемые штрихи, лазер)
// по любым двусторонним каналам: PeerJS (авто), Nostr, наш сервер (запасной путь), ручной WebRTC (обмен кодами), BroadcastChannel (вкладки).
import * as Y from 'yjs';
import { Peer } from 'peerjs';

const T_SV = 1, T_UPDATE = 2, T_CHUNK = 3, T_WINDOW = 4;
const CHUNK = 15000;
// Browser bufferedAmount excludes the OS, router and the recipient's link.
// Bound the bytes ahead of the live pen all the way to the other browser.
const WINDOW = 4;
const PATH_TIMEOUT = 1000;
const INK_PATH_TIMEOUT = 600;

export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  // Бесплатный TURN от PeerJS: выручает, когда прямое соединение невозможно.
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
];

function concat(a, b) { const r = new Uint8Array(a.length + b.length); r.set(a, 0); r.set(b, a.length); return r; }

// Link — один собеседник. pipe: { send(data), close(), onmessage(data), onclose() }
class Link {
  constructor(hub, pipe, kind) {
    this.hub = hub; this.pipe = pipe; this.kind = kind; this.alive = true;
    this.chunks = new Map();
    this.bulk = [];
    this.inFlight = new Map();
    this.completed = new Set();
    // BroadcastChannel multiplexes several senders onto the same Link.
    this.transferId = Math.floor(Math.random() * 0x100000000);
    this.remote = null; // hello собеседника
    this.lastRx = Date.now(); this.pings = false; this.remoteHidden = false; // проверка «жив ли канал»
    pipe.onmessage = (d) => {
      if (!this.alive) return;
      this.lastRx = Date.now();
      if (this.stalled) {
        this.stalled = false;
        // Clear the other side's warning now, even with throttled timers.
        this.ping(typeof document !== 'undefined' && document.hidden);
        this.hub.resync(80);
        this.hub.emitStatus();
      }
      this.receive(d);
    };
    pipe.onclose = () => this.closed();
  }
  start() {
    this.sendJSON(this.hub.helloMsg());
    // Network links identify the participant first. Only the chosen link
    // requests a document. BroadcastChannel has no one-to-one handshake.
    if (this.kind === 'tab') this.requestState();
  }
  // The server can answer WebSocket pings even if encrypted board packets
  // stop reaching the other participant. Check that full round trip too.
  checkPath(now, writing, reset) {
    if (reset) this.pendingProbe = null;
    const timeout = writing ? INK_PATH_TIMEOUT : PATH_TIMEOUT;
    if (this.pendingProbe) {
      if (now - this.pendingProbe.at < timeout) return;
      this.goodProbes = 0;
      if (!this.pathSlow) { this.pathSlow = true; this.hub.emitStatus(); }
    }
    const id = this.probeSeq = (this.probeSeq || 0) + 1;
    this.pendingProbe = { id, at: now, timeout };
    this.sendJSON({ t:'pathCheck', id });
  }
  sendBin(type, payload) {
    if (!this.alive) return;
    const msg = concat(Uint8Array.of(type), payload);
    try {
      if (msg.length <= CHUNK) { this.pipe.send(msg); return; }
      const id = ++this.transferId >>> 0;
      const total = Math.ceil(msg.length / CHUNK);
      if (this.kind !== 'tab' && this.remote?.chunkWindow) {
        this.bulk.push({ id, total, msg, next: 0 });
        this.pump();
        return;
      }
      for (let i = 0; i < total; i++) this.sendChunk(T_CHUNK, {id, total, msg}, i);
    } catch (e) { console.warn('send failed', e); }
  }
  sendChunk(type, {id, total, msg}, i) {
    const head = new Uint8Array(9), dv = new DataView(head.buffer);
    head[0] = type;
    dv.setUint32(1, id); dv.setUint16(5, i); dv.setUint16(7, total);
    this.pipe.send(concat(head, msg.subarray(i * CHUNK, (i + 1) * CHUNK)));
  }
  pump() {
    while (this.alive && this.bulk.length && this.inFlight.size < WINDOW) {
      const job = this.bulk[0], i = job.next++;
      if (job.next === job.total) this.bulk.shift();
      const key = job.id + ':' + i;
      // Recover two consecutive losses without waiting for the periodic sync.
      // Release the slot even if the acknowledgement itself never makes it.
      let retries = 0;
      const retry = () => {
        if (!this.alive || !this.inFlight.has(key)) return;
        if (retries++ === 2) { this.ack(key); return; }
        this.inFlight.set(key, setTimeout(retry, 1500));
        try { this.sendChunk(T_WINDOW, job, i); } catch { this.close(); }
      };
      this.inFlight.set(key, setTimeout(retry, 1500));
      this.sendChunk(T_WINDOW, job, i);
    }
  }
  ack(key) {
    if (!this.inFlight.has(key)) return;
    clearTimeout(this.inFlight.get(key));
    this.inFlight.delete(key);
    try { this.pump(); } catch { this.close(); }
  }
  sendJSON(o) { if (this.alive) try { this.pipe.send(JSON.stringify(o)); } catch (e) { console.warn(e); } }
  ping(hid) { this.sendJSON({ t:'ping', hid, needHello: !this.remote || !!this.stalled, stalled: this.stalled }); }
  requestState(sv) {
    clearTimeout(this.stateTimer);
    if (!this.alive) return;
    // Pending small edits may depend on an image still arriving. Only defer
    // this route, not requests on other connections.
    for (const [id,c] of this.chunks) {
      const age = Date.now() - c.t;
      if (age > 60000) this.chunks.delete(id);
      if (age < 4000) {
        this.stateTimer = setTimeout(() => this.requestState(), 500);
        return;
      }
    }
    this.sendBin(T_SV, sv || Y.encodeStateVector(this.hub.doc));
  }
  receive(d) {
    if (!this.alive) return;
    if (typeof d === 'string') {
      let o; try { o = JSON.parse(d); } catch { return; }
      if (!o || typeof o !== 'object') return;
      if (o.t === 'chunkAck') { this.ack(o.key); return; }
      if (o.t === 'pathCheck') {
        if (this.kind === 'relay' && Number.isSafeInteger(o.id)) this.sendJSON({ t:'pathAck', id:o.id });
        return;
      }
      if (o.t === 'pathAck') {
        if (!this.pendingProbe || o.id !== this.pendingProbe.id) return;
        if (Date.now() - this.pendingProbe.at >= this.pendingProbe.timeout) return;
        this.pendingProbe = null;
        // Do not switch back on one lucky response from an unstable route.
        if (this.pathSlow && ++this.goodProbes >= 2) {
          this.pathSlow = false;
          this.hub.emitStatus();
        }
        return;
      }
      if (o.t === 'resume') {
        // The sender changed routes before we noticed. Pull its missing
        // changes over that exact route, even if our own choice differs.
        if (this.remote && this.kind !== 'tab') this.requestState();
        return;
      }
      if (o.t === 'editCheck') {
        // A missing final edit has no later update to expose a gap. A pure
        // deletion does not advance the Yjs clock, so check that separately.
        const store = this.hub.doc.store;
        const valid = n => Number.isSafeInteger(n) && n >= 0;
        if (!valid(o.client) || !valid(o.clock) || !Array.isArray(o.deleted)) return;
        const missing = Y.getState(store,o.client) < o.clock || o.deleted.slice(0,32).some(pair => {
          if (!Array.isArray(pair) || !valid(pair[0]) || !valid(pair[1])) return false;
          const [client,clock] = pair;
          return Y.getState(store,client) <= clock || !Y.getItem(store,{client,clock}).deleted;
        });
        if (missing) this.requestState();
        return;
      }
      if (o.t === 'ping') {
        const firstPing = !this.pings;
        this.pings = true;
        this.remoteHidden = !!o.hid;
        this.canReply = typeof o.needHello === 'boolean';
        // The return direction may be broken even while we hear this peer.
        if (!!o.stalled !== !!this.sendStalled) {
          this.sendStalled = !!o.stalled;
          this.hub.emitStatus();
        }
        // A live socket doesn't guarantee that the other board received our
        // identity. Answer on this route, even when it isn't the primary one.
        if ((o.needHello || (firstPing && !this.canReply)) && this.lastRx - (this.lastHelloReply || 0) >= 1000) {
          this.lastHelloReply = this.lastRx;
          this.sendJSON(this.hub.helloMsg());
        } else if (this.canReply && typeof document !== 'undefined' && document.hidden) {
          // Background timers may run only once a minute. Answer on receipt.
          this.sendJSON({ t:'pong' });
        }
        return;
      }
      if (o.t === 'pong') return;
      if (o.t === 'hello') { this.remote = o; this.hub.emitStatus(); }
      // Frames already in transit can arrive out of order across a switch.
      const indexed = (o.t === 'live' && Number.isSafeInteger(o.from)) || o.t === 'inkSync' || o.t === 'inkNeed' || (o.t === 'liveEnd' && o.indexed);
      if (Number.isSafeInteger(o.seq) && o.sender) {
        const key = o.sender + ':' + o.t;
        if (o.seq <= (this.hub.latest.get(key) || 0)) return;
        this.hub.latest.set(key, o.seq);
      } else if (o.t !== 'hello' && !indexed && !this.hub.isPrimary(this)) return;
      this.hub.onEphemeral(o, this);
      return;
    }
    const u8 = d instanceof Uint8Array ? d : new Uint8Array(d);
    const type = u8[0];
    if (type === T_CHUNK || type === T_WINDOW) {
      if (u8.length <= 9) return;
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const id = dv.getUint32(1), i = dv.getUint16(5), total = dv.getUint16(7);
      if (i >= total) return;
      let c = this.chunks.get(id);
      if (c && c.parts.length !== total) return;
      if (type === T_WINDOW) this.sendJSON({ t: 'chunkAck', key: id + ':' + i });
      if (this.completed.has(id)) return;
      if (!c) { c = { parts: new Array(total), got: 0 }; this.chunks.set(id, c); }
      if (!c.parts[i]) { c.parts[i] = u8.slice(9); c.got++; }
      c.t = Date.now();
      for (const [k, v] of this.chunks) if (Date.now() - (v.t || 0) > 60000) this.chunks.delete(k); // недошедшие куски не копим
      if (c.got === total) {
        this.chunks.delete(id);
        this.completed.add(id);
        if (this.completed.size > 128) this.completed.delete(this.completed.values().next().value);
        const len = c.parts.reduce((s, p) => s + p.length, 0);
        const all = new Uint8Array(len); let o = 0;
        for (const p of c.parts) { all.set(p, o); o += p.length; }
        this.receive(all);
      }
      return;
    }
    const payload = u8.subarray(1);
    if (type === T_SV) {
      // тот же запрос недавно уже получил ответ (большая передача ещё идёт) — не шлём всё заново
      const key = payload.join(',');
      if (this.lastSvKey === key && Date.now() - this.lastSvAt < (this.remote?.chunkWindow ? 120 : 5000)) return;
      this.lastSvKey = key; this.lastSvAt = Date.now();
      this.sendBin(T_UPDATE, Y.encodeStateAsUpdate(this.hub.doc, payload));
    } else if (type === T_UPDATE) {
      Y.applyUpdate(this.hub.doc, payload, this);
      // пришло изменение, а того, на чём оно держится, у нас нет (что-то потерялось в пути) — сразу просим недостающее
      if (this.hub.missing()) this.hub.resync(400);
    }
  }
  closed() {
    if (!this.alive) return;
    this.alive = false;
    clearTimeout(this.stateTimer);
    for (const timer of this.inFlight.values()) clearTimeout(timer);
    this.inFlight.clear(); this.bulk.length = 0; this.chunks.clear();
    this.hub.links.delete(this);
    if (this.remote && !this.hub.aliveFor(this.remote.id)) this.hub.onEphemeral({ t: 'bye', id: this.remote.id }, this);
    this.hub.emitStatus();
    this.onclose?.();
  }
  close() { try { this.pipe.close(); } catch {} this.closed(); }
}

export class Hub {
  constructor(doc, me) {
    this.doc = doc; this.me = me; this.links = new Set();
    this.primary = new Map();
    this.listeners = { ephemeral: [], status: [] };
    this.seq = 0; this.latest = new Map();
    this.peerState = 'off'; this.peerError = '';
    const deletes = [];
    let checkTimer;
    doc.on('update', (u, origin, _, txn) => {
      for (const l of this.links) {
        if (l === origin || !this.isPrimary(l)) continue;
        if (origin instanceof Link && l.kind !== 'tab' && l.remote?.id === origin.remote?.id) continue;
        l.sendBin(T_UPDATE, u);
      }
      if (!txn?.local || !this.links.size) return;
      // One small checkpoint per burst, even during continuous drawing.
      // Sample up to 32 transactions. The regular full sync remains a fallback.
      const first = txn.deleteSet.clients.entries().next().value;
      if (first?.[1]?.length) {
        if (deletes.length === 32) deletes.shift();
        deletes.push([first[0],first[1][0].clock]);
      }
      if (!checkTimer) checkTimer = setTimeout(() => {
        checkTimer = null;
        this.broadcast({ t:'editCheck', client:doc.clientID, clock:Y.getState(doc.store,doc.clientID), deleted:deletes.splice(0) });
      }, 500);
    });
    // Связь «подвисла» (пропал Wi-Fi, уснул ноутбук): канал вроде открыт, но ничего не доходит.
    // A throttled or sleeping local tab has not been observing the connection.
    let lastTick = Date.now();
    setInterval(() => this.resync(), 15000);
    setInterval(() => {
      const hid = typeof document !== 'undefined' && document.hidden;
      const now = Date.now();
      const resumed = now - lastTick > 5000;
      lastTick = now;
      if (resumed && !hid) this.wake();
      else this.probeRelay(resumed);
      if (!hid) this.checkPaths(now, resumed);
      if (now - (this.lastPeerPing || 0) < 1900 && !resumed) return;
      this.lastPeerPing = now;
      for (const l of [...this.links]) {
        if (!l.alive || l.kind === 'tab') continue;
        if (resumed) l.lastProbe = now;
        const quiet = now - Math.max(l.lastRx, l.lastProbe || 0);
        const legacyHidden = l.remoteHidden && !l.canReply;
        if (!hid && (l.pings || l.kind === 'relay') && !l.stalled && quiet > (legacyHidden ? 90000 : 7000)) {
          l.stalled = true;
          this.emitStatus();
        }
        l.ping(hid);
        // Only the relay's leave/disconnect messages remove a room member.
        // If both boards discard the pipe on silence, neither can ping again.
        if (!hid && l.kind !== 'relay' && l.pings && quiet > (l.remoteHidden ? 90000 : 20000)) {
          l.close();
        }
      }
    }, 500);
    if (typeof window !== 'undefined') {
      const wake = () => this.wake();
      window.addEventListener('online', wake);
      window.addEventListener('pageshow', e => { if (e.persisted) wake(); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
    }
  }
  probeRelay(force = false) {
    const r = this.relay;
    if (r?.ws?.readyState !== 1 || !r.heartbeat || this.stopped) return;
    const now = Date.now(), writing = now - r.lastInk < 4500;
    const slow = !force && !!r.waitingSince && now - r.waitingSince >= 1500;
    if (slow !== r.slow) { r.slow = slow; this.emitStatus(); }
    // Incoming ink alone says nothing about whether our uplink still works.
    if (!force && r.waitingSince && now - r.waitingSince >= (writing ? 2500 : 3500)) {
      r.restart();
      return;
    }
    if (force || now - r.lastCheck >= (writing ? 750 : r.pipes.size ? 1000 : 6000)) {
      if (force || !r.waitingSince) r.waitingSince = now;
      r.lastCheck = now;
      try { r.ws.send('ping'); } catch { r.restart(); }
    }
  }
  // Интернет вернулся или вкладку снова открыли: если прямой связи нет — пробуем сразу, не ждём таймера
  wake() {
    if (this.stopped) return;
    for (const l of this.links) { l.lastProbe = Date.now(); l.pendingProbe = null; }
    this.lastPeerPing = 0;
    if (this.relay && !this.relay.ws) this.connectRelay();
    else if (this.relay?.ws?.readyState > 1) this.relay.restart();
    else this.probeRelay(true);
    this.resync(80);
    if (!this.room) return;
    if (this.rtcAvailable === false) return;
    if ([...this.links].some((l) => l.alive && l.kind === 'peer')) return;
    clearTimeout(this.retryTimer); this.tryHost();
  }
  on(ev, f) { this.listeners[ev].push(f); }
  onEphemeral(o, link) { for (const f of this.listeners.ephemeral) f(o, link); }
  hasBackup(link) {
    for (const l of this.links) {
      if (l.alive && l.kind !== 'tab' && l.kind !== 'relay' && l.remote?.id === link.remote.id) return true;
    }
    return false;
  }
  checkPaths(now, reset = false) {
    const writing = now - this.relay?.lastInk < 1500;
    // Sample on live packets as well as the idle timer. Never send a
    // probe per point, and keep only one outstanding probe per link.
    if (!reset && now - this.lastPathCheck < (writing ? 180 : 490)) return;
    this.lastPathCheck = now;
    for (const l of this.links) {
      if (l.kind !== 'relay' || !l.remote?.pathCheck) continue;
      if (l.pathSlow || this.hasBackup(l)) l.checkPath(now, writing, reset);
      else l.pendingProbe = null;
    }
  }
  healthy(l) {
    return l.alive && !l.stalled && !l.sendStalled &&
      (l.kind !== 'relay' || (!this.relay?.slow && !l.pathSlow && this.relay?.ws?.readyState === 1));
  }
  emitStatus() {
    // Choose separately for each participant. A third person who only has
    // WebRTC must not disappear when the first two have a working relay.
    const previous = this.primary, next = new Map();
    const rank = l => (this.healthy(l) ? 0 : 2) + (l.kind === 'relay' ? 0 : 1);
    for (const l of this.links) {
      if (!l.alive || l.kind === 'tab' || !l.remote) continue;
      const old = next.get(l.remote.id);
      if (!old || rank(l) < rank(old)) next.set(l.remote.id, l);
    }
    this.primary = next;
    for (const [id,l] of next) {
      if (l === previous.get(id)) continue;
      l.requestState();
      if (previous.has(id)) {
        l.sendJSON({ t:'resume' });
        this.onEphemeral({t:'routeChanged'}, l);
      }
    }
    const status = this.status();
    for (const f of this.listeners.status) f(status);
  }
  helloMsg() { return { t: 'hello', id: this.me.id, name: this.me.name, color: this.me.color, indexedInk: true, chunkWindow: true, pathCheck:true }; }
  // Самопроверка: каждый обменивается «что у меня есть» и получает то, чего не хватает.
  // Если какое-то сообщение потерялось (оборвалась связь посреди передачи), записи всё равно дойдут — сами, без перезахода.
  missing() { const st = this.doc.store; return !!(st.pendingStructs || st.pendingDs); }
  resync(delay = 0) {
    if (this.resyncT) return;
    this.resyncT = setTimeout(() => {
      this.resyncT = 0;
      const sv = Y.encodeStateVector(this.doc);
      for (const l of this.primary.values()) l.requestState(sv);
    }, delay);
  }
  isPrimary(link) {
    return link.alive && (link.kind === 'tab' || this.primary.get(link.remote?.id) === link);
  }
  aliveFor(id) { for (const l of this.links) if (l.alive && l.remote && l.remote.id === id && l.kind !== 'tab') return l; return null; }
  status() {
    const seen = new Map();
    for (const l of this.links) if (l.kind !== 'tab' && l.remote && l.alive) { const r = seen.get(l.remote.id) || { ...l.remote, via: [] }; r.via.push(l.kind); seen.set(l.remote.id, r); }
    const tabs = [...this.links].filter((l) => l.kind === 'tab').length;
    let nostrOpen = 0, nostrTotal = 0;
    try { const socks = this.getRelaySockets ? this.getRelaySockets() : {}; for (const ws of Object.values(socks)) { nostrTotal++; if (ws && ws.readyState === 1) nostrOpen++; } } catch {}
    const relayOpen = !!(this.relay && this.relay.ws && this.relay.ws.readyState === 1);
    for (const [id,p] of seen) p.primary = this.primary.get(id)?.kind;
    const delayed = [...this.primary.values()].some(l => !this.healthy(l));
    return { peers: [...seen.values()], delayed, tabs, peerState: this.peerState, peerError: this.peerError, nostrOpen, nostrTotal, relayOpen, startedAt: this.startedAt || 0, online: !!this.startedAt };
  }
  broadcast(o) {
    if (this.relay && (o.t === 'live' || o.t === 'inkHead' || o.t === 'inkSync')) {
      this.relay.lastInk = Date.now();
      if (o.from === 0) this.probeRelay();
      this.checkPaths(this.relay.lastInk);
    }
    const ordered = ['cur', 'pv', 'summon', 'view', 'inkHead'].includes(o.t);
    const s = JSON.stringify(ordered ? { ...o, sender: this.me.id, seq: ++this.seq } : o);
    for (const l of this.links) if (l.alive && (o.t === 'hello' || this.isPrimary(l))) try { l.pipe.send(s); } catch {}
  }
  addPipe(pipe, kind) {
    const l = new Link(this, pipe, kind);
    this.links.add(l); l.start(); this.emitStatus();
    return l;
  }

  // --- Вкладки одного браузера ---
  startTabs(room) {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('doska-' + room);
    const pipe = { send: (d) => bc.postMessage(d), close: () => bc.close(), onmessage: null, onclose: null };
    bc.onmessage = (e) => pipe.onmessage?.(e.data);
    this.addPipe(pipe, 'tab');
  }

  // --- Авто: сервер-«знакомство» PeerJS. Кто первый занял id комнаты — ждёт, второй подключается.
  startPeer(room) {
    this.room = room; this.stopped = false; this.startedAt = Date.now();
    this.startRelay(room);
    setInterval(() => this.emitStatus(), 3000);
    // Privacy settings can expose the WebRTC constructor and still deny it.
    // Check once before starting either direct transport and its retry loop.
    try { new RTCPeerConnection({ iceServers: [] }).close(); this.rtcAvailable = true; }
    catch { this.rtcAvailable = false; this.setPeer('off'); return; }
    this.startNostr(room);
    this.tryHost();
  }
  // --- Основной путь через сервер lodl.ru. При сбое используется готовый канал WebRTC.
  // Сервер пересылает куски между участниками доски. Всё зашифровано ключом из ссылки на доску
  // (часть ссылки после # браузер серверу не отправляет), поэтому сервер содержимое не видит.
  async startRelay(room) {
    if (typeof WebSocket === 'undefined' || typeof location === 'undefined' || !/^https?:$/.test(location.protocol) || !globalThis.crypto?.subtle) return;
    try {
      const enc = new TextEncoder();
      const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('lodl-relay:' + room)));
      const hex = [...h.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
      const key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('lodl-key:' + room)), 'AES-GCM', false, ['encrypt', 'decrypt']);
      this.relay = { hex, key, tries: 0, pipes: new Map() };
      this.connectRelay();
    } catch (e) { console.warn('relay init', e); }
  }
  connectRelay() {
    const R = this.relay;
    if (!R || this.stopped) return;
    clearTimeout(R.timer);
    if (R.ws) return;
    let ws;
    try { ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/relay?room=' + R.hex); } catch { this.retryRelay(); return; }
    ws.binaryType = 'arraybuffer';
    R.ws = ws;
    R.heartbeat = false; R.slow = false;
    const opening = setTimeout(() => { if (R.ws === ws) R.restart(); }, 12000);
    const enc = new TextEncoder(), dec = new TextDecoder();
    const inChain = new Map(); // расшифровка асинхронная — держим порядок кусков от каждого участника
    const drop = (pid) => { const pp = R.pipes.get(pid); R.pipes.delete(pid); inChain.delete(pid); pp?.onclose?.(); };
    const open = (pid) => {
      const old = R.pipes.get(pid); if (old && old.link?.alive) return old;
      const live = [], bulk = [];
      let sending = false;
      async function drain() {
        if (sending) return;
        sending = true;
        let burst = 0;
        try {
          while ((live.length || bulk.length) && ws.readyState === 1 && R.pipes.get(pid) === pipe) {
            if (ws.bufferedAmount > CHUNK) { await new Promise(resolve => setTimeout(resolve, 8)); continue; }
            // Let the pen through when syncing images, but keep the document progressing.
            const interactive = live.length && (!bulk.length || burst < 8);
            const d = (interactive ? live : bulk).shift();
            burst = interactive ? burst + 1 : 0;
            const body = typeof d === 'string' ? concat(Uint8Array.of(0), enc.encode(d)) : concat(Uint8Array.of(1), d instanceof Uint8Array ? d : new Uint8Array(d));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, R.key, body));
            const out = new Uint8Array(16 + ct.length);
            new DataView(out.buffer).setUint32(0, pid); out.set(iv, 4); out.set(ct, 16);
            if (ws.readyState === 1 && R.pipes.get(pid) === pipe) ws.send(out);
          }
        } catch { if (ws.readyState === 1) ws.close(); }
        finally { sending = false; }
      }
      const pipe = {
        send: (d) => {
          // A finished letter is a small document update. Keep it alongside
          // the live pen instead of behind every chunk of an image upload.
          const smallEdit = d[0] === T_UPDATE && d.byteLength <= 4096;
          (typeof d === 'string' || smallEdit ? live : bulk).push(d);
          void drain();
        },
        close: () => { if (R.pipes.get(pid) === pipe) R.pipes.delete(pid); },
        onmessage: null, onclose: null,
      };
      R.pipes.set(pid, pipe);
      pipe.link = this.addPipe(pipe, 'relay');
      return pipe;
    };
    ws.onopen = () => { if (R.ws === ws) this.emitStatus(); };
    ws.onmessage = (e) => {
      if (R.ws !== ws) return;
      if (typeof e.data === 'string') {
        if (e.data === 'pong') {
          R.waitingSince = 0;
          if (R.slow) { R.slow = false; this.emitStatus(); }
          return;
        }
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'hi') {
          clearTimeout(opening); R.tries = 0; R.waitingSince = 0;
          R.me = m.id; R.heartbeat = !!m.heartbeat; R.lastCheck = Date.now();
          for (const pid of m.peers || []) open(pid);
        }
        else if (m.t === 'join') open(m.id);
        else if (m.t === 'leave') drop(m.id);
        return;
      }
      const u8 = new Uint8Array(e.data);
      if (u8.length < 17) return;
      const from = new DataView(u8.buffer).getUint32(0);
      const source = R.pipes.get(from);
      const prev = inChain.get(from) || Promise.resolve();
      const next = prev.then(async () => {
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(4, 16) }, R.key, u8.subarray(16)));
        if (R.ws !== ws || ws.readyState !== 1 || (source && !R.pipes.has(from))) return;
        let pipe = R.pipes.get(from);
        if (!pipe || !pipe.link?.alive) pipe = open(from); // канал закрыли из-за тишины, а участник снова на связи
        pipe.onmessage?.(plain[0] === 0 ? dec.decode(plain.subarray(1)) : plain.slice(1));
      }).catch(() => {}); // чужой ключ или испорченный кусок — молча пропускаем
      inChain.set(from, next);
    };
    const disconnect = () => {
      clearTimeout(opening);
      if (R.ws !== ws) return;
      R.ws = null;
      for (const pid of [...R.pipes.keys()]) drop(pid);
      this.emitStatus();
      this.retryRelay();
    };
    ws.onclose = disconnect;
    // A blackholed TCP connection can take much longer to emit close.
    R.restart = () => {
      disconnect();
      try { ws.close(); } catch {}
    };
    ws.onerror = () => {};
  }
  retryRelay() {
    const R = this.relay; if (!R || this.stopped) return;
    clearTimeout(R.timer);
    const ms = Math.min(15000, 250 * 2 ** Math.min(R.tries++, 6));
    R.timer = setTimeout(() => this.connectRelay(), ms + Math.random() * 250);
  }
  // Запасной путь знакомства: открытые Nostr-реле (их десятки по миру, блокировка одного не страшна)
  async startNostr(room) {
    try {
      const { joinRoom, getRelaySockets } = await import('trystero');
      this.getRelaySockets = getRelaySockets;
      const tr = joinRoom({ appId: 'doska-tutor-board-v1', password: 'doska:' + room, rtcConfig: { iceServers: ICE_SERVERS }, relayConfig: { redundancy: 8, warnOnRelayFailure: false } }, 'r-' + room);
      this.tr = tr;
      const act = tr.makeAction('d');
      const pipes = new Map(), links = new Map();
      const join = (pid) => {
        const pipe = { send: (d) => { act.send(d, { target: pid }).catch(() => {}); }, close: () => {}, onmessage: null, onclose: null };
        pipes.set(pid, pipe); links.set(pid, this.addPipe(pipe, 'nostr'));
      };
      tr.onPeerJoin = join;
      tr.onPeerLeave = (pid) => { const pp = pipes.get(pid); pipes.delete(pid); links.delete(pid); pp?.onclose?.(); };
      act.onMessage = (data, ctx) => {
        const l = links.get(ctx.peerId);
        if (!l || !l.alive) join(ctx.peerId); // канал закрыли из-за тишины, а собеседник снова на связи
        pipes.get(ctx.peerId)?.onmessage?.(data);
      };
    } catch (e) { console.warn('nostr signalling failed', e); }
  }
  stopPeer() { this.stopped = true; this.peer?.destroy(); this.peer = null; if (this.relay) { clearTimeout(this.relay.timer); try { this.relay.ws?.close(); } catch {} } this.setPeer('off'); }
  setPeer(s, err = '') { this.peerState = s; this.peerError = err; this.emitStatus(); }
  hostId() { return 'doska-' + this.room.toLowerCase(); }
  peerOpts() { return { config: { iceServers: ICE_SERVERS }, debug: 1 }; }
  retry(ms) {
    clearTimeout(this.retryTimer);
    if (this.stopped) return;
    this.retryTimer = setTimeout(() => this.tryHost(), ms + Math.random() * 1000);
  }
  wrapConn(conn) {
    const pipe = { send: (d) => conn.send(d), close: () => conn.close(), onmessage: null, onclose: null };
    conn.on('data', (d) => pipe.onmessage?.(d));
    conn.on('close', () => pipe.onclose?.());
    conn.on('error', () => pipe.onclose?.());
    // если ICE оборвался, PeerJS может не прислать close — следим сами
    const pc = conn.peerConnection;
    let dcT = 0;
    if (pc) pc.addEventListener('iceconnectionstatechange', () => {
      clearTimeout(dcT);
      if (['failed', 'closed'].includes(pc.iceConnectionState)) pipe.onclose?.();
      else if (pc.iceConnectionState === 'disconnected') dcT = setTimeout(() => { if (pc.iceConnectionState === 'disconnected') { try { conn.close(); } catch {} pipe.onclose?.(); } }, 20000);
    });
    if (conn.dataChannel) conn.dataChannel.binaryType = 'arraybuffer';
    return pipe;
  }
  tryHost() {
    if (this.stopped || [...this.links].some(l => l.kind === 'peer' && l.alive)) return;
    this.peer?.destroy();
    this.setPeer('connecting');
    let peer;
    try { peer = new Peer(this.hostId(), this.peerOpts()); } catch (e) { this.setPeer('error', 'Прямая связь недоступна'); return; }
    this.peer = peer;
    clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      if (this.peer === peer && this.peerState === 'connecting') { this.setPeer('error', 'Сервер PeerJS не отвечает'); this.retry(15000); }
    }, 12000);
    peer.on('open', () => { if (this.peer === peer) { clearTimeout(this.openTimer); this.setPeer('waiting'); } });
    peer.on('connection', (conn) => {
      conn.on('open', () => {
        if (this.peer !== peer || this.stopped) { conn.close(); return; }
        const link = this.addPipe(this.wrapConn(conn), 'peer');
        link.onclose = () => { if (this.peer === peer) this.setPeer('waiting'); };
        this.setPeer('connected');
      });
    });
    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (err.type === 'unavailable-id') { peer.destroy(); this.tryGuest(); return; }
      this.onPeerError(err);
    });
    peer.on('disconnected', () => { if (this.peer === peer && !this.stopped) try { peer.reconnect(); } catch {} });
  }
  tryGuest() {
    if (this.stopped) return;
    if (this.peer && !this.peer.destroyed) try { this.peer.destroy(); } catch {}
    const peer = new Peer(this.peerOpts());
    this.peer = peer;
    peer.on('open', () => {
      if (this.peer !== peer) return;
      const conn = peer.connect(this.hostId(), { reliable: true, serialization: 'raw' });
      const t = setTimeout(() => { if (this.peer === peer && !conn.open) { conn.close(); this.retry(2000); } }, 15000);
      conn.on('open', () => {
        clearTimeout(t);
        if (this.peer !== peer || this.stopped) { conn.close(); return; }
        const link = this.addPipe(this.wrapConn(conn), 'peer');
        this.setPeer('connected');
        link.onclose = () => { if (this.peer === peer) { this.setPeer('connecting'); this.retry(800); } };
      });
    });
    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (err.type === 'peer-unavailable') { this.retry(300); return; } // хозяин ушёл — займём его место
      this.onPeerError(err);
    });
  }
  onPeerError(err) {
    console.warn('peer error', err.type, err);
    // уже соединены напрямую — сервер знакомства больше не нужен, связь не рвём
    if ([...this.links].some((l) => l.kind === 'peer' && l.alive)) return;
    const map = {
      network: 'Нет связи с сервером знакомства',
      'server-error': 'Сервер знакомства недоступен',
      'socket-error': 'Сервер знакомства недоступен',
      'socket-closed': 'Сервер знакомства отключился',
      'browser-incompatible': 'Браузер не поддерживает WebRTC',
      webrtc: 'Не удалось установить прямое соединение',
    };
    this.setPeer('error', map[err.type] || ('Ошибка: ' + err.type));
    this.retry(5000);
  }
}

// --- Ручное подключение без серверов: обмен двумя кодами ---
async function pack(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let data = bytes;
  if (typeof CompressionStream !== 'undefined') {
    const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    data = new Uint8Array(await new Response(cs).arrayBuffer());
  }
  let s = ''; for (const b of data) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpack(code) {
  const b64 = code.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const data = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  let bytes = data;
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    bytes = new Uint8Array(await new Response(ds).arrayBuffer());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
function waitIce(pc) {
  return new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, 5000);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}
function chanPipe(pc, ch) {
  ch.binaryType = 'arraybuffer';
  const pipe = { send: (d) => ch.send(d), close: () => { ch.close(); pc.close(); }, onmessage: null, onclose: null };
  ch.onmessage = (e) => pipe.onmessage?.(e.data);
  ch.onclose = () => pipe.onclose?.();
  pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed'].includes(pc.connectionState)) pipe.onclose?.(); });
  return pipe;
}

export class ManualConnect {
  constructor(hub) { this.hub = hub; }
  // Шаг 1 (у того, кто начинает): создать код-приглашение
  async createOffer() {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.ch = this.pc.createDataChannel('doska', { ordered: true });
    this.ch.onopen = () => this.hub.addPipe(chanPipe(this.pc, this.ch), 'manual');
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitIce(this.pc);
    return 'A' + (await pack(this.pc.localDescription.toJSON()));
  }
  // Шаг 2 (у второго): вставить приглашение, получить ответный код
  async acceptOffer(code) {
    code = code.trim();
    if (code[0] !== 'A') throw new Error('Это не код-приглашение (он начинается с буквы A)');
    const offer = await unpack(code.slice(1));
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc.ondatachannel = (e) => {
      const ch = e.channel;
      ch.onopen = () => this.hub.addPipe(chanPipe(this.pc, ch), 'manual');
    };
    await this.pc.setRemoteDescription(offer);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await waitIce(this.pc);
    return 'B' + (await pack(this.pc.localDescription.toJSON()));
  }
  // Шаг 3 (у первого): вставить ответный код
  async acceptAnswer(code) {
    code = code.trim();
    if (code[0] !== 'B') throw new Error('Это не ответный код (он начинается с буквы B)');
    await this.pc.setRemoteDescription(await unpack(code.slice(1)));
  }
}
