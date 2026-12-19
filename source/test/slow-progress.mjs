import assert from 'node:assert/strict';
import {browser, room, errors, shutdown, sleep, until} from './network-harness.mjs';
try {
  const pair=await Promise.all([browser(),browser()]);
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  await both("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"')");
  await until(async()=> (await both('!!document.querySelector(".status.green")')).every(Boolean),'paired');
  await sleep(900);
  // Both server pongs are normal, each direction of board traffic takes 1.5s.
  await both(`{
    const l=[...d.hub.links].find(l=>l.kind==='relay'),rx=l.pipe.onmessage;
    window.socket0=d.hub.relay.ws;
    l.pipe.onmessage=data=>setTimeout(()=>rx(data),1500);
    window.fast=()=>{l.pipe.onmessage=rx};
  }`);
  const [a,b]=pair;
  for(let i=0;i<8;i++){
    const y=180+45*i;
    await a.pen('mousePressed',350,y);await a.pen('mouseMoved',470,y);await a.pen('mouseReleased',470,y);
    await sleep(700);
  }
  await until(()=>b.ev("d.items.size===8"),'8 strokes delivered',9000);
  const state=await both("[socket0===d.hub.relay.ws,d.hub.status().delayed,d.hub.status().peers[0]?.rtt]");
  console.log('same socket, warning, RTT',state);
  assert.ok(state.every(([same,delayed,rtt])=>same && delayed && rtt>=2900),'delivery is slow but making progress');
  await both("fast()");
  await until(async()=> (await both('!!document.querySelector(".status.green")')).every(Boolean),'back to green',3000);
  await sleep(2000);
  assert.deepEqual(await both("d.items.size===8 && !d.hub.status().delayed"),[true,true]);
  assert.deepEqual(errors,[]);
  console.log('PASS slow path keeps making progress and recovers');
} finally { await shutdown(); }
