// Independent end-to-end test. Shut the local listener and interrupt real TCP
// connections. Neither the browser's WebSocket API nor its timers are patched.
import { once } from 'node:events';
import assert from 'node:assert/strict';
import {browser, room, errors, shutdown, server, sleep, until} from './network-harness.mjs';
try {
  const {port}=server.address(), sockets=new Set();
  server.on('upgrade',(_,s)=>{sockets.add(s);s.on('close',()=>sockets.delete(s))});
  const pair=await Promise.all([browser(),browser()]);
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  const green=async()=> (await both('!!document.querySelector(".status.green")')).every(Boolean);
  const count=async n=>(await both('d.items.size')).every(k=>k===n);
  const enter=async()=>{
    await both("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"')");
    await until(green,'connected');
  };
  const write=async(p,x,y,release=true)=>{
    await p.pen('mousePressed',x,y);await p.pen('mouseMoved',x+130,y);
    if(release)await p.pen('mouseReleased',x+130,y);
  };
  await enter();
  const [a,b]=pair;
  await write(a,230,200);
  await until(()=>count(1),'control');
  assert.equal(sockets.size,2);
  server.close();
  for(const s of sockets)s.destroy();
  await until(async()=> (await both('!document.querySelector(".status.green")')).every(Boolean),'no green while disconnected',2000);
  await write(b,230,310);
  await write(a,230,410);
  await a.ev('d.undo.undo();void 0');
  await sleep(10100);
  await write(a,230,530,false);
  const t=Date.now();
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  await until(green,'automatic reconnect',20000);
  await until(()=>b.pixel(300,530),'held pen after return',3000);
  const latency=Date.now()-t;
  console.log('first remote pixel after server returns',latency);
  await a.pen('mouseReleased',360,530);
  await until(()=>count(3),'reconciled after interruption');
  const signature="d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])";
  const [left,right]=await both(signature);
  assert.deepEqual(left,right);
  await sleep(600);
  await Promise.all(pair.map(p=>p.send('Page.reload',{})));
  await until(async()=> (await both("!!window.__doska && !window.d && !!document.querySelector('.page.on')")).every(Boolean),'reload');
  await both("void(window.d=__doska)");
  await enter();
  await sleep(900);
  assert.deepEqual(await both(signature),[left,left]);
  assert.ok(latency<3000,'long backoff during a recently interrupted lesson');
  assert.deepEqual(errors,[]);
  console.log('PASS real server restart, held pen, undo, both clients reopened');
} finally { await shutdown(); }
