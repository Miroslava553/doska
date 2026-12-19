// One clock per browser. RTT includes encryption and both browser queues.
// Several probes can be in flight so a slow answer is still measurable.
export class Delivery {
  constructor() {
    this.seq = 0;
    this.pending = new Map();
    this.slow = false;
    this.reset();
  }
  reset() {
    this.pending.clear();
    this.since = this.at = this.rtt = this.good = this.bad = 0;
    this.sentAt = 0;
    this.lost = false;
  }
  probe(now, active) {
    if (now - this.sentAt < (active || this.slow ? 240 : 740)) return;
    this.sentAt = now;
    if (!this.since) this.since = now;
    this.pending.set(++this.seq, now);
    if (this.pending.size > 32) this.pending.delete(this.pending.keys().next().value);
    return this.seq;
  }
  ack(id, now) {
    const sent = this.pending.get(id);
    if (sent === undefined) return false;
    for (const key of this.pending.keys()) if (key <= id) this.pending.delete(key);
    this.rtt = Math.max(1, now - sent);
    this.at = now;
    this.since = this.pending.values().next().value || 0;
    if (this.rtt <= 600) {
      this.bad = 0;
      if (++this.good >= 2) this.slow = this.lost = false;
    } else {
      this.good = 0;
      if (++this.bad >= 2 || this.rtt > 1400) this.slow = true;
      if (this.rtt < 1400) this.lost = false;
    }
    return true;
  }
  check(now, active) {
    if (this.pending.size >= 2 && this.since && now - this.since >= (active ? 800 : 1250)) {
      this.slow = this.lost = true;
      this.good = 0;
    }
  }
  fresh(now) {
    return !!this.at && now-this.at <= 1800 && !this.lost;
  }
}

// Keep the server unless another route is demonstrably better. Never promote
// an untested backup on timeout. A physically closed route is removed separately.
export function chooseRoute(links, previous, now) {
  const server = links.find(l => l.kind === 'relay');
  const possible = links.filter(l => !l.stalled && !l.sendStalled && l.delivery.fresh(now));
  const direct = possible.filter(l => l !== server && !l.delivery.slow &&
      (!l.delivery.since || now - l.delivery.since < 600))
    .sort((a,b) => a.delivery.rtt - b.delivery.rtt);
  const best = direct.includes(previous) ? previous : direct[0];
  if (!server) return best || possible[0] || (links.includes(previous) ? previous : links[0]);
  const failed = server.stalled || server.sendStalled || server.hub.relay?.ws?.readyState !== 1;
  if (failed) return best || possible.find(l => l !== server) || server;
  const path = server.delivery;
  if (!best) return server;
  // An old, fast answer from before the stall isn't proof of a usable
  // alternative. Require a reply to a probe sent during the outage.
  if (path.lost && best !== previous && best.delivery.at-best.delivery.rtt < path.since) return server;
  if (path.slow || server.hub.relay?.slow) {
    if (path.lost || best.delivery.rtt + 150 < path.rtt || server.hub.relay?.slow) return best;
  }
  // A reconnected socket must prove it can reach the same peer.
  if (previous === best && server.remote.pathCheck && path.good < 2) return best;
  return server;
}
