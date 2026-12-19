// Real-time exercise with two isolated profiles, default 45 minutes, including
// 10 minutes with no input. --quick is a short smoke test, not a lesson.
import assert from 'node:assert/strict';
import { browser, until, sleep, errors, shutdown, url } from './network-harness.mjs';
const quick=process.argv.includes('--quick');
try {
  const pair=await Promise.all([browser(),browser()]);
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  await Promise.all(pair.map(async p=>{
    await p.send('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.WebSocket=class extends WebSocket {
        constructor(addr,...args) {
          if (new URL(addr).hostname!=='127.0.0.1') throw Error('local relay only');
          super(addr,...args);
        }
      };
    `});
    await p.send('Page.navigate',{url:url.replace('?nopeer','')});
    await until(()=>p.ev('!!window.__doska && !window.d && !!document.querySelector(".page.on")'),'invite');
    await p.ev("void(window.d=__doska)");
  }));
  const green=async()=> (await both("!!document.querySelector('.status.green') && d.hub.status().peers[0]?.primary==='relay'")).every(Boolean);
  await until(green,'connected');
  try {
    await until(async()=> (await both("d.hub.status().peers[0]?.via.includes('rtc')")).every(Boolean),'automatic standby',14000);
  } catch(e) {
    console.log(JSON.stringify(await both("[d.hub.rtcAvailable,[...d.hub.links].map(l=>[l.kind,l.remote?.standby,!!l.standbyTimer,l.negotiating?.connectionState,l.negotiating?.signalingState]),d.hub.events.filter(e=>e.event.includes('standby'))]")));
    throw e;
  }
  await both("window.socket0=d.hub.relay.ws;window.warnings=0;d.hub.on('status',s=>{if(s.delayed||!s.peers.length||s.peers[0].primary!=='relay')warnings++})");
  const start=Date.now(), samples=[];
  console.log('paired',new Date().toISOString(),await both("d.hub.diagnostics().version"));
  const stable=async n=> (await both('d.items.size')).every(x=>x===n);
  let total=0;
  for(let block=0;block<(quick?2:35);block++){
    const due=Date.now()+(quick?0:60000);
    if(block===1){
      console.log('idle start',new Date().toISOString());
      await sleep(quick?2000:600000);
      console.log('idle end',new Date().toISOString(),await both("warnings"));
      assert.ok(await green());
    }
    const untilBlock=due+(block===1&&!quick?600000:0);
    await both("d.S.view.z="+(block%2?0.3:1)+"; window.dispatchEvent(new Event('resize'))");
    for(let i=0;i<10;i++){
      const simultaneous=i%3===0, y=160+40*i;
      const strokes=simultaneous ? pair : [pair[i%2]];
      const t=Date.now();
      await Promise.all(strokes.map(async p=>{
        const row=p===pair[0]?y:y+18;
        await p.pen('mousePressed',350,row);
        await p.pen('mouseMoved',470,row);
        const receiver=pair[1-pair.indexOf(p)];
        await until(()=>receiver.pixel(410,row),'visible before lift',5000);
        samples.push(Date.now()-t);
      }));
      await Promise.all(strokes.map(p=>p.pen('mouseReleased',470,p===pair[0]?y:y+18)));
      total+=strokes.length;
      await until(()=>stable(total),'saved on both boards');
      if(!quick) await sleep(Math.max(0,(untilBlock-Date.now())/(10-i)));
    }
    const ordered=samples.slice().sort((x,y)=>x-y);
    assert.deepEqual(await both("d.hub.relay.ws===socket0"),[true,true],'stable sockets');
    assert.deepEqual(await both("warnings"),[0,0],'stable routes');
    console.log(JSON.stringify({minutes:(Date.now()-start)/60000,total,p95:ordered[Math.ceil(ordered.length*.95)-1],max:ordered.at(-1),warnings:await both('warnings')}));
  }
  const [a,b]=await both("d.pageItems().map(i=>[i.id,i.pts,i.x,i.y,i.z])");
  assert.deepEqual(a,b); assert.equal(a.length,total);
  assert.deepEqual(errors,[]);
  console.log('PASS geometry and order',total,new Date().toISOString());
} finally { await shutdown(); }
