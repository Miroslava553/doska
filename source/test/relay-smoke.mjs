// Explicit opt-in only. Synthetic guest session with a fresh random room.
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { browser, until, sleep, errors, shutdown } from './network-harness.mjs';
try {
  const mode=process.argv[2];
  assert.ok(['--candidate','--mixed','--published'].includes(mode),'choose which clients to test with the live relay');
  const key=randomBytes(6).toString('hex').match(/.{4}/g).join('-');
  const pair=await Promise.all([browser({liveRelay:true}),browser({liveRelay:true})]);
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  await Promise.all(pair.map(async (p,i)=>{
    if(mode==='--published'||(i===1 && mode==='--mixed')){
      const auto=mode==='--published';
      await p.send('Page.navigate',{url:'https://lodl.ru/'+(auto?'':'?nopeer')+'#r='+key});
      await until(()=>p.ev('location.hostname==="lodl.ru" && !!window.__doska && !!document.querySelector(".page.on")'),'site',30000);
      await p.ev("void(window.d=__doska)");
      if(auto) return; // Real invite, no manual route selection.
    }else{
      await p.ev(`window.WebSocket=class extends WebSocket {
        constructor(addr) {
          const u=new URL(addr);
          if(u.pathname!=='/api/relay')throw Error('only the test relay');
          super('wss://lodl.ru/api/relay'+u.search);
        }
      }; void 0`);
    }
    await p.ev("d.hub.startedAt=Date.now();d.hub.startRelay('"+key+"')");
  }));
  await until(async()=> (await both('!!document.querySelector(".status.green")')).every(Boolean),'two guests',20000);
  const slots=[],rtts=[];
  await both("window.socket0=d.hub.relay.ws;window.warnings=0;d.hub.on('status',s=>{if(s.delayed||!s.peers.length)warnings++});void 0");
  for(let n=0;n<24;n++){
    const t=Date.now(), y=160+15*n;
    await Promise.all(pair.map(async (p,i)=>{
      const x=230+300*i;
      await p.pen('mousePressed',x,y);
      await p.pen('mouseMoved',x+100,y);
      await until(()=>pair[1-i].pixel(x+50,y),'remote pen before lift',7000);
      slots.push(Date.now()-t);
    }));
    await Promise.all(pair.map((p,i)=>p.pen('mouseReleased',330+300*i,y)));
    await until(async()=> (await both('d.items.size')).every(v=>v===(n+1)*2),'both saved');
    rtts.push(...(await both("d.hub.status().peers[0].rtt")).filter(Boolean));
    await sleep(60);
  }
  const stats=a=>{a.sort((x,y)=>x-y);return {n:a.length,median:a[Math.floor(a.length/2)],p95:a[Math.ceil(.95*a.length)-1],max:a.at(-1)}};
  console.log({mode,version:await both('d.hub.diagnostics?.().version'),firstPixelMs:stats(slots),sampledRTT:stats(rtts),errors});
  const [a,b]=await both("d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])");
  assert.deepEqual(a,b);assert.equal(a.length,48);assert.deepEqual(errors,[]);
  console.log('PASS 48 strokes, same order and geometry');
  // Sample growth on the other user's live canvas while both pens move
  // continuously. The completed drawing and the local pen are on other rows.
  await Promise.all(pair.map((p,i)=>p.ev(`{
    const cx=document.querySelector('#cv-over').getContext('2d');
    let end=-1,last;
    window.track={gaps:[],x:-1};
    function frame(){
      const row=cx.getImageData(230,${i?550:600},520,1).data;
      for(let x=519;x>end;x--)if(row[x*4+3]>30){
        const now=performance.now();
        if(last) track.gaps.push(Math.round(now-last));
        last=now; track.x=end=x; break;
      }
      if(end<490)requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);void 0;
  }`)));
  const pen=(type,x)=>Promise.all(pair.map((p,i)=>p.pen(type,x,i?600:550)));
  await pen('mousePressed',230);
  for(let i=1;i<=125;i++){
    await pen('mouseMoved',230+4*i);
    await sleep(20);
  }
  await until(async()=> (await both('track.x>=490')).every(Boolean),'continuous remote ink',4000);
  const gaps=await both('track.gaps');
  await pen('mouseReleased',730);
  await until(async()=> (await both('d.items.size===50')).every(Boolean),'final count');
  const sockets=await both("socket0===d.hub.relay.ws");
  console.log({progressGaps:gaps.map(stats),sockets,warnings:await both('warnings'),route:await both('d.hub.status().peers[0].primary')});
  const [left,right]=await both("d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])");
  assert.deepEqual(left,right);assert.equal(left.length,50);
  assert.deepEqual(sockets,[true,true]);
  assert.ok(gaps.every(a=>a.length>10 && a.at(-1)<1000),'unexplained stall');
  assert.deepEqual(errors,[]);
  console.log('PASS continuous writing on both screens');
} finally { await shutdown(); }
