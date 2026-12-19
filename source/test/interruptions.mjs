import assert from 'node:assert/strict';
import {browser, room, errors, shutdown, sleep, until} from './network-harness.mjs';

try {
  const [a,b]=await Promise.all([browser(),browser()]);
  const pair=[a,b];
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  const ready=async n=>(await both("d.hub.status().peers.length==="+n+" && !!document.querySelector('.status.green')")).every(Boolean);
  const saved=async n=>(await both("d.items.size")).every(i=>i===n);
  const open=(p,rtc)=>p.ev("d.hub.startedAt=Date.now();d.hub.rtcAvailable="+rtc+";d.hub.startRelay('"+room+"')");
  const line=async(p,x,y,release=true)=>{
    await p.pen('mousePressed',x,y);
    await p.pen('mouseMoved',x+130,y);
    if(release)await p.pen('mouseReleased',x+130,y);
  };
  await Promise.all(pair.map(p=>open(p,true)));
  const route=async kind=>(await both('d.hub.status().peers[0]?.primary')).every(k=>k===kind);
  await until(async()=>await ready(1) && (await both('d.hub.status().peers[0].via.includes("rtc")')).every(Boolean),'automatic encrypted signalling');
  await sleep(900);
  for(let i=0;i<3;i++){
    const [writer,reader]=i%2?[a,b]:[b,a], y=210+i*40;
    await writer.ev(`{
      const ws=d.hub.relay.ws, send=ws.send.bind(ws);
      ws.send=msg=>{if(typeof msg==='string')send(msg)};
      window.unblock=()=>{ws.send=send};
    }`);
    const t=Date.now();
    await line(writer,230,y,false);
    await until(()=>reader.pixel(300,y),'first visible stroke after one-way drop',3500);
    console.log('first visible after one-way interruption',Date.now()-t);
    assert.ok(await writer.ev("d.hub.status().peers[0].primary==='rtc'"));
    await writer.pen('mouseReleased',360,y);
    await writer.ev('unblock()');
    await until(()=>saved(i+1),'commit');
    await until(()=>route('relay'),'back on primary',4200);
    await sleep(600);
  }
  // A third participant cannot send updates. The other pair
  // must still write, and the warning should identify the correct person.
  const c=await browser();
  await c.ev("d.hub.me.id='third';void 0");
  await open(c,false);
  await until(()=>ready(2),'third participant');
  await until(()=>c.ev('d.items.size===3'),'initial sync');
  await both("window.originalSocket=d.hub.relay.ws;void 0");
  await c.ev(`{
    const send=WebSocket.prototype.send;
    WebSocket.prototype.send=function(data){if(typeof data==='string')send.call(this,data)};
    window.restoreAll=()=>{WebSocket.prototype.send=send};
  }`);
  await until(async()=> (await both('d.hub.status().peers.filter(p=>p.delayed).map(p=>p.id).join()')).every(ids=>ids==='third'),'per-peer warning',3300);
  await Promise.all([line(a,230,375),line(b,230,375)]);
  await until(()=>saved(5),'working pair');
  await sleep(3200);
  assert.deepEqual(await both("originalSocket===d.hub.relay.ws"),[true,true]);
  await c.ev("restoreAll()");
  await until(async()=>await ready(2) && await c.ev('d.items.size===5'),'third recovered',9000);
  await c.ev("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
  await until(()=>ready(1),'cached page leaves');
  await c.ev("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
  await until(()=>ready(2),'back from cache');
  await c.send('Page.navigate',{url:'about:blank'});
  try { await until(()=>ready(1),'third left'); }
  catch(e) {
    console.log(JSON.stringify(await both("[d.hub.status().peers.map(p=>[p.id==='third',p.via,p.delayed]),[...d.hub.links].map(l=>[l.kind,l.remote?.id==='third',Date.now()-l.lastRx,l.delivery.slow])]")));
    console.log(await c.ev("location.protocol"));
    throw e;
  }
  // Completely isolated browser, including its backup. Insert and undo while
  // offline. Verify full state after recovery and an additional sync.
  await a.ev(`{
    const send=WebSocket.prototype.send;
    WebSocket.prototype.send=function(){};
    for(const l of [...d.hub.links]) if(l.kind==='rtc') l.close();
    window.onlineAgain=()=>{WebSocket.prototype.send=send;window.dispatchEvent(new Event('online'))};
  }`);
  await line(a,210,455); await line(a,500,455);
  await a.ev('d.undo.undo();void 0');
  await line(b,210,525);
  await sleep(10500);
  await a.ev("onlineAgain()");
  await until(async()=>await ready(1) && await saved(7),'offline merge',10000);
  await both('d.hub.resync();void 0');
  await sleep(900);
  const [left,right]=await both("d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])");
  assert.equal(left.length,7);
  assert.deepEqual(left,right);
  assert.equal(await b.pixel(550,455),false);
  assert.deepEqual(errors,[]);
  console.log('PASS automatic backup, 3 participants, 10.5s disconnect, undo, convergence');
} finally { await shutdown(); }
