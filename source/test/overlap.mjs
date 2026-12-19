// During a network change the old socket can stay in the room for tens
// of seconds after a replacement arrives. Keep both server-side sockets.
import { strict as assert } from 'node:assert';
import {browser, room, errors, shutdown, server, sleep, until} from './network-harness.mjs';
const sockets=[];
server.on('upgrade',(_,s)=>sockets.push(s));
try {
  const group=await Promise.all([browser(),browser(),browser()]);
  const all=code=>Promise.all(group.map(p=>p.ev(code)));
  for(const p of group){
    await p.ev("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"')");
    await until(()=>p.ev("d.hub.relay?.heartbeat"),'server accepted');
  }
  const green=async()=> (await all('d.hub.status().peers.length===2 && !!document.querySelector(".status.green")')).every(Boolean);
  await until(green,'connected');
  await all('window.ws0=d.hub.relay.ws;void 0');
  const [a,b,c]=group;
  sockets[0].pause();
  const t=Date.now();
  await a.pen('mousePressed',350,270);
  await a.pen('mouseMoved',490,270);
  await until(()=>a.ev('ws0!==d.hub.relay.ws && d.hub.relay?.heartbeat'),'new connection',5500);
  await b.pen('mousePressed',350,370);
  await b.pen('mouseMoved',490,370);
  try {
    await until(async()=>await a.pixel(410,370) && await b.pixel(410,270) && await c.pixel(410,270) && await green(),'two-way ink',2300);
  } catch(e) {
    console.log(JSON.stringify(await all("[...d.hub.links].filter(l=>l.kind==='relay').map(l=>[l.number,l.delivery.rtt,l.delivery.lost,d.hub.isPrimary(l)])")));
    throw e;
  }
  console.log('bidirectional pixels after silent uplink loss',Date.now()-t);
  assert.deepEqual(await all('ws0===d.hub.relay.ws'),[false,true,true]);
  await a.pen('mouseReleased',490,270);await b.pen('mouseReleased',490,370);
  sockets[0].resume();
  await sleep(900);
  await until(green,'late close ignored');
  const [x,y,z]=await all("d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])");
  assert.equal(x.length,2);
  assert.deepEqual(x,y);assert.deepEqual(y,z);
  assert.deepEqual(errors,[]);
  console.log('PASS three clients, overlapping old and new sockets');
} finally { for(const s of sockets)s.resume();await shutdown(); }
