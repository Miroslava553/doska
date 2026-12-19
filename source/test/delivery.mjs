import assert from 'node:assert/strict';
import { browser, until, sleep, errors, room, shutdown } from './network-harness.mjs';

try {
  const [a,b] = await Promise.all([browser(),browser()]);
  const both = expr => Promise.all([a,b].map(p=>p.ev(expr)));
  const route = () => both("d.hub.status().peers[0]?.primary");
  const count = p => p.ev("d.items.size");
  const draw = async (p,y) => {
    await p.pen('mousePressed',350,y); await p.pen('mouseMoved',470,y);
    await sleep(100); await p.pen('mouseReleased',470,y);
  };
  await both("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"')");
  await until(async()=> (await route()).every(k=>k==='relay'),'paired');
  await draw(a,200);
  await until(async()=>await count(b)===1,'control stroke');
  await sleep(500);
  // Server heartbeat succeeds, but no encrypted packets arrive in one direction.
  await b.ev(`{
    const ws=window.original=d.hub.relay.ws, receive=ws.onmessage, q=[];
    ws.onmessage=e=>{if(typeof e.data==='string')receive(e);else q.push(e)};
    window.restore=()=>{ws.onmessage=receive;q.forEach(e=>receive(e));return q.length};
  }`);
  const start = Date.now();
  let warning, recovered;
  for(let i=0;i<5;i++){
    await draw(a,250+i*60);
    for(let j=0;j<8;j++){
      await sleep(95);
      if(!warning && await b.ev("!!document.querySelector('.status.yellow')")) warning=Date.now()-start;
      if(!recovered && await b.ev("original!==d.hub.relay.ws && !!document.querySelector('.status.green')")) recovered=Date.now()-start;
    }
  }
  const before = await count(b);
  console.log({warning,recovered,before,buffered:await b.ev("restore()")});
  await until(async()=>await count(b)===6,'catch up');
  // A working but moderately latent relay beats a much slower standby.
  const offer=await a.ev('window.mc=new __MC(d.hub); mc.createOffer()');
  const answer=await b.ev('window.mc=new __MC(d.hub); mc.acceptOffer('+JSON.stringify(offer)+')');
  await a.ev('mc.acceptAnswer('+JSON.stringify(answer)+')');
  await until(async()=> (await both("d.hub.status().peers[0]?.via.includes('manual')")).every(Boolean),'backup');
  await both(`{
    window.switched=false;
    d.hub.on('status',s=>{if(s.peers[0]?.primary==='manual') window.switched=true});
    for(const l of d.hub.links) if(l.kind==='manual'||l.kind==='relay'){
      const old=l.pipe.onmessage;
      l.pipe.onmessage=data=>setTimeout(()=>{if(l.alive)old(data)},l.kind==='relay'?365:2300);
    }
  }`);
  await sleep(2200);
  const counts=[];
  for(let i=0;i<5;i++){
    await draw(a,260+i*60); await sleep(600);
    counts.push(await count(b));
  }
  const switched=await both("switched");
  if(switched.some(Boolean)) console.log(JSON.stringify(await both("d.hub.diagnostics().events.filter(e=>e.event==='route'||e.event==='timeout'||e.event==='closed')")));
  console.log({counts,switched,route:await route(),errors});
  assert.ok(warning<2300 && recovered<4600 && before===6,'no standby: must warn and repair silent one-way loss automatically');
  assert.deepEqual(switched,[false,false]);
  assert.deepEqual(counts,[7,8,9,10,11]);
  assert.deepEqual(errors,[]);
} finally {
  await shutdown();
}
