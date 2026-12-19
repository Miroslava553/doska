// Синхронизация: Yjs-документ + «эфемерные» сообщения (курсоры, рисуемые штрихи, лазер)
// Сначала сервер Lodl, в резерве WebRTC. BroadcastChannel связывает локальные вкладки.
import * as Y from 'yjs';
import { Peer } from 'peerjs';
import { Delivery, chooseRoute } from './delivery.js';

const T_SV = 1, T_UPDATE = 2, T_CHUNK = 3, T_WINDOW = 4;
const CHUNK = 15000;
// Browser bufferedAmount excludes the OS, router and the recipient's link.
// Bound the bytes ahead of the live pen all the way to the other browser.
const WINDOW = 4;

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
    this.delivery = new Delivery();
    this.number = ++hub.serial;
    this.lastInkRx = this.lastInkSent = 0;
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
    const p = this.delivery;
    if (reset) p.reset();
    const id = p.probe(now, writing);
    if (id) this.sendJSON({ t:'pathCheck', id, ink:this.lastInkSent });
    const was = p.slow;
    p.check(now, writing);
    if (!was && p.slow) {
      this.hub.record('timeout',this);
      this.hub.emitStatus();
      this.repair(now);
    }
  }
  repair(now) {
    if (!this.hub.isPrimary(this) || now - (this.repaired || 0) < 1200) return;
    this.repaired = now;
    this.sendJSON({t:'resume'});
    this.requestState();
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
    if (!this.inFlight.size && !this.bulk.length && this.deferredCheck) {
      // Ask for a fresh vector after finishing a large transfer. Reusing an
      // old vector here would send the entire image a second time.
      this.deferredCheck = false;
      this.sendJSON({t:'stateReady'});
    }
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
      if (age < 4000 && Date.now() - c.started < 8000) {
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
      if (o.t === 'standby') {
        if (this.kind === 'relay' && this.remote?.standby) this.hub.negotiate(this,o);
        return;
      }
      if (o.t === 'chunkAck') { this.ack(o.key); return; }
      if (o.t === 'pathCheck') {
        if (this.kind !== 'tab' && Number.isSafeInteger(o.id)) this.sendJSON({ t:'pathAck', id:o.id, ink:this.lastInkRx });
        return;
      }
      if (o.t === 'pathAck') {
        const p = this.delivery, was = p.slow, now = Date.now();
        if (!p.ack(o.id, now)) return;
        this.hub.record('ack',this,{ms:p.rtt, ink:Number.isSafeInteger(o.ink) ? o.ink : 0});
        if (this.inkWaiting && o.ink >= this.inkWaiting.n) this.inkWaiting = null;
        if (this.inkWaiting && now - this.inkWaiting.at > Math.max(650, p.rtt*2)) {
          this.repair(now);
          this.inkWaiting = null;
        }
        if (was && !p.slow) this.repair(now);
        if (was !== p.slow || p.good <= 2 || this.hub.primary.get(this.remote?.id)?.delivery.slow) this.hub.emitStatus();
        return;
      }
      if (o.t === 'stateReady') {
        if (this.remote && this.kind !== 'tab') this.requestState();
        return;
      }
      if (o.t === 'resume') {
        // The sender changed routes before we noticed. Pull its missing
        // changes over that exact route, even if our own choice differs.
        if (this.remote && this.kind !== 'tab' && Date.now() - (this.resumed || 0) > 400) {
          this.resumed = Date.now();
          this.requestState();
          this.hub.replay(this);
          this.hub.onEphemeral({t:'routeChanged'}, this);
        }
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
      if (o.t === 'hello') {
        this.remote = o;
        this.hub.emitStatus();
        if (this.probes()) this.checkPath(Date.now(),true,false);
        if (this.kind === 'relay' && o.standby && this.hub.me.id < o.id) this.hub.scheduleStandby(this);
      }
      if (o.t === 'live' || o.t === 'inkSync') {
        if (Number.isSafeInteger(o.ink)) this.lastInkRx = Math.max(this.lastInkRx,o.ink);
        this.hub.lastInk = this.lastRx;
        this.hub.record('receive',this,{ink:this.lastInkRx});
      }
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
      if (!c) { c = { parts: new Array(total), got: 0, started:Date.now() }; this.chunks.set(id, c); }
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
      if (this.remote?.directCheck && (this.inFlight.size || this.bulk.length)) {
        this.deferredCheck = true;
        return;
      }
      // тот же запрос недавно уже получил ответ (большая передача ещё идёт) — не шлём всё заново
      const key = payload.join(',');
      if (this.lastSvKey === key && Date.now() - this.lastSvAt < (this.remote?.chunkWindow ? 120 : 5000)) return;
      this.lastSvKey = key; this.lastSvAt = Date.now();
      this.sendBin(T_UPDATE, Y.encodeStateAsUpdate(this.hub.doc, payload));
    } else if (type === T_UPDATE) {
      Y.applyUpdate(this.hub.doc, payload, this);
      // пришло изменение, а того, на чём оно держится, у нас нет (что-то потерялось в пути) — сразу просим недостающее
      if (this.hub.missing()) { this.hub.record('gap',this); this.hub.resync(160); }
    }
  }
  probes() {
    return this.kind !== 'tab' && (this.kind === 'relay' ? this.remote?.pathCheck : this.remote?.directCheck);
  }
  closed() {
    if (!this.alive) return;
    this.alive = false;
    this.hub.record('closed',this);
    clearTimeout(this.stateTimer);
    clearTimeout(this.standbyTimer);
    this.negotiating?.close();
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
    this.serial = this.inkSeq = this.lastInk = 0;
    this.events = [];
    this.eventIndex = 0;
    this.recent = [];
    this.listeners = { ephemeral: [], status: [] };
    this.seq = 0; this.latest = new Map();
    this.peerState = 'off'; this.peerError = '';
    const deletes = [];
    let checkTimer;
    doc.on('update', (u, origin, _, txn) => {
      if (txn?.local && this.links.size) {
        // Replay the original Yjs operations, never recreate objects with new IDs.
        // Include undo/delete operations and don't replay across a large edit.
        if (u.length > 4096) this.recent.length = 0;
        else {
          this.recent.push({at:Date.now(),u});
          if (this.recent.length > 32) this.recent.shift();
        }
      }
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
    }, 250);
    if (typeof window !== 'undefined') {
      const wake = () => this.wake();
      window.addEventListener('online', wake);
      // Some browsers freeze a page in the back/forward cache while its
      // socket is still open. Explicitly leave on navigation, never on blur.
      window.addEventListener('pagehide', () => {
        this.suspended = true;
        if (this.relay) {
          clearTimeout(this.relay.timer);
          this.relay.ws?.close(1000);
        }
        for (const l of [...this.links]) if (l.kind!=='tab' && l.kind!=='relay') l.close();
      });
      window.addEventListener('pageshow', e => {
        if (e.persisted || this.suspended) { this.suspended=false; wake(); }
      });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
    }
  }
  probeRelay(force = false, penDown = false) {
    const r = this.relay;
    if (r?.ws?.readyState !== 1 || !r.heartbeat || this.stopped) return;
    const now = Date.now(), writing = now - this.lastInk < 4500;
    const slow = !force && !!r.waitingSince && now - r.waitingSince >= 1500;
    if (slow !== r.slow) { r.slow = slow; this.emitStatus(); }
    // Incoming ink alone says nothing about whether our uplink still works.
    if (!force && r.waitingSince && now - r.waitingSince >= (writing ? 3250 : 4000)) {
      r.restart('server-timeout');
      return;
    }
    // On pen-down shorten the idle gap without resetting an unanswered ping.
    const interval = penDown && !r.waitingSince ? 200 : writing ? 750 : r.pipes.size ? 1000 : 6000;
    if (force || now - r.lastCheck >= interval) {
      if (force || !r.waitingSince) r.waitingSince = now;
      r.lastCheck = now;
      try { r.ws.send('ping'); } catch { r.restart(); }
    }
  }
  // Интернет вернулся или вкладку снова открыли: если прямой связи нет — пробуем сразу, не ждём таймера
  wake() {
    if (this.stopped || this.suspended) return;
    this.record('wake');
    for (const l of this.links) { l.lastProbe = Date.now(); l.delivery.reset(); }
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
  // Session-only diagnostics. Never store names, IDs, board keys or pen coordinates.
  record(event,l,fields) {
    this.events[this.eventIndex++ % 1024] = {at:Math.round(performance.now()),event,link:l?.number,via:l?.kind,...fields};
  }
  diagnostics() {
    const i = this.eventIndex % 1024;
    return {version:typeof __VERSION__ === 'string' ? __VERSION__ : '',events:this.events.slice(i).concat(this.events.slice(0,i))};
  }
  replay(link) {
    const recent = this.recent.filter(e => Date.now()-e.at < 8000).map(e=>e.u);
    if (recent.length) link.sendBin(T_UPDATE,Y.mergeUpdates(recent));
  }
  checkPaths(now, reset = false) {
    const writing = now - this.lastInk < 2000;
    for (const l of this.links) {
      if (l.probes()) l.checkPath(now, writing, reset);
    }
    // A server pong by itself cannot repair broken room forwarding. Rejoin
    // once, with a cooldown, without disconnecting unrelated healthy peers.
    const r = this.relay;
    if (!r || r.ws?.readyState !== 1 || !r.pipes.size || now - (r.rejoined || 0) < 15000) return;
    const dead = [...r.pipes.values()].every(({link:l}) => {
      if (!l?.remote) return l && (r.noDataSince ? now-r.noDataSince > 2600 : now-l.lastRx > 7000);
      const p=l.delivery;
      if (p.lost && p.since && now-l.lastRx>1500) r.noDataSince ||= p.since;
      // Slow links can have several probes in flight. Progress is measured
      // from the latest valid reply, not just the oldest pending request.
      const quiet = now - Math.max(p.since,p.at);
      return p.lost && p.since && quiet > (now-l.lastRx>1500 ? 2600 : 3500) && !l.remoteHidden;
    });
    if (dead) {
      r.rejoined = now;
      r.restart('peer-timeout');
    }
  }
  healthy(l) {
    return l.alive && !l.stalled && !l.sendStalled && !l.delivery.slow &&
      (!l.probes() || !!l.delivery.at) &&
      (l.kind !== 'relay' || (!this.relay?.slow && this.relay?.ws?.readyState === 1));
  }
  emitStatus() {
    // Choose separately for each participant. A third person who only has
    // WebRTC must not disappear when the first two have a working relay.
    const previous = this.primary, next = new Map();
    const candidates = new Map();
    for (const l of this.links) {
      if (!l.alive || l.kind === 'tab' || !l.remote) continue;
      if (!candidates.has(l.remote.id)) candidates.set(l.remote.id,[]);
      candidates.get(l.remote.id).push(l);
    }
    for (const [id,links] of candidates) next.set(id,chooseRoute(links,previous.get(id),Date.now()));
    this.primary = next;
    for (const [id,l] of next) {
      if (l === previous.get(id)) continue;
      this.record('route',l,{previous:previous.get(id)?.number});
      l.requestState();
      if (previous.has(id)) {
        this.replay(l);
        l.sendJSON({ t:'resume' });
        this.onEphemeral({t:'routeChanged'}, l);
      }
    }
    const status = this.status();
    for (const f of this.listeners.status) f(status);
  }
  helloMsg() { return { t:'hello', id:this.me.id, name:this.me.name, color:this.me.color, indexedInk:true, chunkWindow:true, pathCheck:true, directCheck:true, standby:!!this.rtcAvailable }; }
  // Use the encrypted room itself to negotiate a backup when external
  // signalling is unreachable. The lower ID makes the only offer.
  scheduleStandby(link, delay=1800) {
    if (!this.rtcAvailable || !link.alive || link.standbyTimer || this.stopped) return;
    link.standbyTimer=setTimeout(()=>{
      link.standbyTimer=null;
      if (![...this.links].some(l=>l.kind!=='relay' && l.kind!=='tab' && l.remote?.id===link.remote.id))
        this.negotiate(link);
      this.scheduleStandby(link,30000);
    },delay);
  }
  async negotiate(link,msg) {
    if (!this.rtcAvailable || !link.alive || this.stopped) return;
    const offerer = this.me.id < link.remote.id;
    if (msg && (typeof msg.sdp!=='string' || msg.sdp.length>32000 || msg.type!==(offerer?'answer':'offer'))) return;
    let pc=link.negotiating;
    try {
      if (msg && offerer) {
        if (pc && msg.n===link.offerId) await pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
        return;
      }
      if (pc || (!offerer && !msg)) return;
      pc=link.negotiating=new RTCPeerConnection({iceServers:ICE_SERVERS});
      const cancel=()=>{
        if (link.negotiating===pc) { link.negotiating=null; pc.close(); }
      };
      const deadline=setTimeout(cancel,18000);
      const attach=ch=>{
        ch.onopen=()=>{
          if (!link.alive || link.negotiating!==pc || this.stopped) return cancel();
          clearTimeout(deadline);
          link.negotiating=null;
          const direct=this.addPipe(chanPipe(pc,ch),'rtc');
          direct.onclose=()=>pc.close();
        };
      };
      if (offerer) {
        link.offerId=(link.offerId||0)+1;
        attach(pc.createDataChannel('lodl',{ordered:true}));
      } else {
        pc.ondatachannel=e=>attach(e.channel);
        await pc.setRemoteDescription({type:'offer',sdp:msg.sdp});
      }
      await pc.setLocalDescription(offerer ? await pc.createOffer() : await pc.createAnswer());
      await waitIce(pc);
      if (link.alive && link.negotiating===pc)
        link.sendJSON({t:'standby',n:offerer?link.offerId:msg.n,type:pc.localDescription.type,sdp:pc.localDescription.sdp});
    } catch {
      if (pc && link.negotiating===pc) { link.negotiating=null; pc.close(); }
      this.record('standby-unavailable',link);
    }
  }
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
    for (const [id,p] of seen) {
      const link=this.primary.get(id);
      p.primary = link?.kind;
      p.delayed = !link || !this.healthy(link);
      p.checking = link?.probes() && !link.delivery.at && !link.delivery.slow;
      p.rtt = link?.delivery.rtt;
    }
    const delayed = [...this.primary.values()].some(l => !this.healthy(l));
    return { peers: [...seen.values()], delayed, tabs, peerState: this.peerState, peerError: this.peerError, nostrOpen, nostrTotal, relayOpen, startedAt: this.startedAt || 0, online: !!this.startedAt };
  }
  broadcast(o) {
    const pen = o.t === 'live' || o.t === 'inkSync';
    if (pen || o.t === 'inkHead') {
      this.lastInk = Date.now();
      if (o.from === 0) this.probeRelay(false,true);
      if (pen) o = {...o,ink:++this.inkSeq};
    }
    const ordered = ['cur', 'pv', 'summon', 'view', 'inkHead'].includes(o.t);
    const s = JSON.stringify(ordered ? { ...o, sender: this.me.id, seq: ++this.seq } : o);
    for (const l of this.links) if (l.alive && (o.t === 'hello' || this.isPrimary(l))) try {
      if (pen && l.kind !== 'tab') {
        l.lastInkSent=o.ink;
        if (l.remote?.directCheck) l.inkWaiting ||= {n:o.ink,at:this.lastInk};
        this.record('send',l,{ink:o.ink});
      }
      l.pipe.send(s,o);
    } catch { this.record('send-error',l); }
    if (pen && o.from === 0) this.checkPaths(this.lastInk);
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
    if (!R || this.stopped || this.suspended) return;
    clearTimeout(R.timer);
    if (R.ws) return;
    let ws;
    try { ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/relay?room=' + R.hex); } catch { this.retryRelay(); return; }
    ws.binaryType = 'arraybuffer';
    R.ws = ws;
    R.heartbeat = false; R.slow = false; R.noDataSince = 0;
    const opening = setTimeout(() => { if (R.ws === ws) R.restart('handshake-timeout'); }, 12000);
    const enc = new TextEncoder(), dec = new TextDecoder();
    const inChain = new Map(); // расшифровка асинхронная — держим порядок кусков от каждого участника
    const drop = (pid) => { const pp = R.pipes.get(pid); R.pipes.delete(pid); inChain.delete(pid); pp?.onclose?.(); };
    const open = (pid) => {
      const old = R.pipes.get(pid); if (old && old.link?.alive) return old;
      const live = [], bulk = [];
      const queued = new Map();
      let sending = false;
      const drain = async () => {
        if (sending) return;
        sending = true;
        let burst = 0;
        try {
          while ((live.length || bulk.length) && ws.readyState === 1 && R.pipes.get(pid) === pipe) {
            if (ws.bufferedAmount > CHUNK) { await new Promise(resolve => setTimeout(resolve, 8)); continue; }
            // Let the pen through when syncing images, but keep the document progressing.
            const interactive = live.length && (!bulk.length || burst < 8);
            const packet = (interactive ? live : bulk).shift();
            if (packet.key) queued.delete(packet.key);
            const d = packet.d;
            burst = interactive ? burst + 1 : 0;
            const body = typeof d === 'string' ? concat(Uint8Array.of(0), enc.encode(d)) : concat(Uint8Array.of(1), d instanceof Uint8Array ? d : new Uint8Array(d));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, R.key, body));
            const out = new Uint8Array(16 + ct.length);
            new DataView(out.buffer).setUint32(0, pid); out.set(iv, 4); out.set(ct, 16);
            if (ws.readyState === 1 && R.pipes.get(pid) === pipe) {
              ws.send(out);
              const ms = Math.round(performance.now()-packet.at);
              if (ms > 40 || packet.ink) this.record('socket-send',pipe.link,{ms,ink:packet.ink,bytes:ws.bufferedAmount});
            }
          }
        } catch (e) {
          this.record('encrypt-error',pipe.link,{type:e.name});
          if (ws.readyState === 1) ws.close();
        }
        finally { sending = false; }
      };
      const pipe = {
        send: (d,meta) => {
          // A finished letter is a small document update. Keep it alongside
          // the live pen instead of behind every chunk of an image upload.
          const smallEdit = d[0] === T_UPDATE && d.byteLength <= 4096;
          const key = ['cur','view','inkHead'].includes(meta?.t) && meta.t;
          if (key && queued.has(key)) { queued.get(key).d=d; return; }
          const packet={d,key,ink:meta?.ink,at:performance.now()};
          if (key) queued.set(key,packet);
          (typeof d === 'string' || smallEdit ? live : bulk).push(packet);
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
          if (R.waitingSince) this.record('server-reply',null,{ms:Date.now()-R.waitingSince});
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
      R.noDataSince = 0;
      const from = new DataView(u8.buffer).getUint32(0);
      const source = R.pipes.get(from), received=performance.now();
      if (!source) return; // a late packet from a connection which already left
      const prev = inChain.get(from) || Promise.resolve();
      const next = prev.then(async () => {
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(4, 16) }, R.key, u8.subarray(16)));
        if (R.ws !== ws || ws.readyState !== 1 || source!==R.pipes.get(from)) return;
        let pipe = R.pipes.get(from);
        if (!pipe || !pipe.link?.alive) pipe = open(from); // канал закрыли из-за тишины, а участник снова на связи
        const ms=Math.round(performance.now()-received);
        if (ms>30) this.record('decrypt-queue',pipe.link,{ms});
        pipe.onmessage?.(plain[0] === 0 ? dec.decode(plain.subarray(1)) : plain.slice(1));
      }).catch(() => this.record('receive-error',source.link));
      inChain.set(from, next);
    };
    const disconnect = () => {
      clearTimeout(opening);
      if (R.ws !== ws) return;
      R.ws = null;
      // Remember an interrupted lesson across failed connection attempts.
      // Never keep a lone or hidden client in a tight retry loop.
      if (R.pipes.size) R.interrupted = Date.now();
      for (const pid of [...R.pipes.keys()]) drop(pid);
      this.emitStatus();
      this.retryRelay();
    };
    ws.onclose = e => { if (R.ws === ws) this.record('socket-closed',null,{code:e.code}); disconnect(); };
    // A blackholed TCP connection can take much longer to emit close.
    R.restart = (reason = 'restart') => {
      this.record(reason);
      disconnect();
      try { ws.close(); } catch {}
    };
    ws.onerror = () => {};
  }
  retryRelay() {
    const R = this.relay; if (!R || this.stopped || this.suspended) return;
    clearTimeout(R.timer);
    const now = Date.now();
    const lesson = now - (R.interrupted || 0) < 30000 && !document.hidden;
    const fast = lesson && !R.tries && now - (R.lastFast || 0) > 5000;
    if (fast) R.lastFast = now;
    const ms = Math.min(lesson ? 1500 : 15000, 250 * 2 ** Math.min(R.tries++, 6));
    R.timer = setTimeout(() => this.connectRelay(), fast ? Math.random()*100 : ms + Math.random()*250);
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
    if (this.stopped || this.suspended || [...this.links].some(l => l.kind === 'peer' && l.alive)) return;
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
