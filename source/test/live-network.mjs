// Run after node build.mjs in source/. Use the actual build, isolated from user data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const children = [], profiles = [], sockets = [], errors = [];
const staticDir = fileURLToPath(new URL('../dist/lodl/',import.meta.url));
await fs.access(path.join(staticDir,'index.html'));
const root = await fs.mkdtemp(path.join(os.tmpdir(),'lodl-live-test-'));
Object.assign(process.env,{DATA_DIR:root,STATIC_DIR:staticDir,SITE_URL:'http://127.0.0.1',
  SMTP_HOST:'',SMTP_USER:'',SHOP_ID:'',SECRET_KEY:''});
const {server,db} = createRequire(import.meta.url)('../../server/index.js');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const room = 'abcd-efgh-jkmn';
const url = 'http://127.0.0.1:' + server.address().port + '/?nopeer#r=' + room;
async function until(fn, label, timeout = 10000) {
  const started = Date.now();
  do { if (await fn()) return Date.now() - started; await sleep(20); } while (Date.now() - started < timeout);
  throw Error('Timed out: ' + label + ' ' + errors.join('; '));
}
async function browser() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lodl-ink-'));
  profiles.push(profile);
  const executable = process.env.CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'chromium');
  const proc = spawn(executable, ['--headless=new','--remote-debugging-port=0','--no-first-run','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns','--disable-background-networking','--disable-extensions','--disable-renderer-backgrounding','--disable-background-timer-throttling','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--user-data-dir='+profile,'about:blank'], {windowsHide:true,stdio:'ignore'});
  children.push(proc);
  let port;
  await until(async () => { try { port = (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim(); return !!port; } catch { return false; } }, 'Chrome start');
  const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  sockets.push(ws); await once(ws,'open');
  const pending = new Map(); let seq = 0;
  ws.onmessage = ({ data }) => {
    const m=JSON.parse(data);
    if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if(!m.id) return;
    const p=pending.get(m.id); pending.delete(m.id);
    if(m.error) p.reject(Error(m.error.message)); else p.resolve(m.result);
  };
  const send = (method,params={}) => new Promise((resolve,reject) => {const id=++seq; pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
  const ev = async expression => {
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1000,height:720,deviceScaleFactor:1,mobile:false});
  // Direct RTC uses host candidates only. No public signalling or VPN is needed for this regression.
  await send('Page.addScriptToEvaluateOnNewDocument',{source:"window.RTCPeerConnection=class extends RTCPeerConnection {constructor(){super({iceServers:[]})}};"});
  await send('Page.navigate',{url});
  await until(()=>ev('!!window.__doska && !!document.querySelector(".page.on")'),'board ready');
  await ev("window.d=__doska;window.banners=[];new MutationObserver(mm=>{for(const m of mm) for(const n of m.addedNodes) if(n.nodeType===1 && n.closest('.toasts')) banners.push(n.textContent)}).observe(document.body,{subtree:true,childList:true});");
  const mouse = (type,x,y,buttons=1,modifiers=0) => send('Input.dispatchMouseEvent',{type, x,y,buttons,modifiers,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1});
  const pen = (type,x,y) => send('Input.dispatchMouseEvent',{
    type, x, y, pointerType:'pen', button:'left', buttons:type === 'mouseReleased' ? 0 : 1,
    force:type === 'mouseReleased' ? 0 : 0.6
  });
  const pixel = (x,y) => ev("(()=>{const c=document.querySelector('#cv-over'),cx=c.getContext('2d'),a=cx.getImageData("+x+","+y+",1,1).data;return a[3] > 30})()");
  return {ev,mouse,pen,pixel,send};
}
try {
  const [a,b]=await Promise.all([browser(),browser()]);
  const offer=await a.ev('window.mc=new __MC(d.hub); mc.createOffer()');
  const answer=await b.ev('window.mc=new __MC(d.hub); mc.acceptOffer('+JSON.stringify(offer)+')');
  await a.ev('mc.acceptAnswer('+JSON.stringify(answer)+')');
  const via=(p,k)=>p.ev("d.hub.status().peers[0]?.via.includes("+JSON.stringify(k)+")");
  await until(async()=>await via(a,'manual')&&await via(b,'manual'),'direct WebRTC');
  await a.mouse('mousePressed',210,245);await a.mouse('mouseMoved',300,245);
  const directMs=await until(()=>b.pixel(260,245),'direct ink before lift');
  await a.mouse('mouseReleased',300,245,0);
  await Promise.all([a,b].map(p=>p.ev("d.hub.startRelay('"+room+"')")));
  await until(async()=>await via(a,'relay')&&await via(b,'relay'),'encrypted backup');
  // Delay the packets from the first route. All browser writes still travel over
  // both actual transports. This reproduces a live relay alongside a stalled direct path.
  for(const p of [a,b]) await p.ev("(()=>{let l=[...d.hub.links].find(l=>l.kind==='manual'),receive=l.pipe.onmessage;l.pipe.onmessage=data=>setTimeout(()=>{if(l.alive)receive(data)},850)})()");
  await Promise.all([a.mouse('mousePressed',220,310),b.mouse('mousePressed',220,450)]);
  await Promise.all([a.mouse('mouseMoved',350,310),b.mouse('mouseMoved',350,450)]);
  const backupMs=await until(async()=>await b.pixel(275,310)&&await a.pixel(275,450),'simultaneous ink on backup',750);
  await Promise.all([a.mouse('mouseMoved',420,310),b.mouse('mouseMoved',420,450)]);
  await until(async()=>await b.pixel(389,310)&&await a.pixel(389,450),'growing preview');
  await sleep(900);
  await Promise.all([a.mouse('mouseReleased',420,310,0),b.mouse('mouseReleased',420,450,0)]);
  const strokes=p=>p.ev("Array.from(d.items.values()).filter(i=>i.type==='stroke').map(i=>i.id).sort()");
  await until(async()=>(await strokes(a)).length===3 && (await strokes(b)).length===3,'three committed strokes');
  assert.deepEqual(await strokes(a),await strokes(b));
  await a.ev("mc.pc.close()");
  await until(async()=>!await via(a,'manual') && !await via(b,'manual'),'direct route closed');
  await a.mouse('mouseMoved',290,540,0);
  await a.mouse('mousePressed',260,365);await a.mouse('mouseMoved',355,365,1,8);
  await until(()=>b.pixel(315,365),'Shift preview before lift');
  assert.equal(await b.pixel(290,540),false,'ordinary cursor stays hidden while remote ink arrives');
  await a.mouse('mouseMoved',260,250,1,8);
  await until(async()=>await b.pixel(260,300) && !await b.pixel(315,365),'Shift replacement');
  await a.mouse('mouseReleased',260,250,0);
  await until(async()=>(await strokes(b)).length===4,'Shift commit');
  // Lose the only route while a pen stays down. The receiver missed the corner;
  // to see both edges after reconnect it must receive the active stroke checkpoint.
  await a.mouse('mousePressed',210,520); await a.mouse('mouseMoved',300,520);
  await until(()=>b.pixel(245,520),'start of interrupted stroke');
  await b.ev('d.hub.relay.ws.close()');
  await until(async()=>!await via(a,'relay'),'relay went offline');
  await a.mouse('mouseMoved',300,600);await a.mouse('mouseMoved',420,600);
  await b.mouse('mousePressed',500,480);await b.mouse('mouseMoved',610,480);await b.mouse('mouseReleased',610,480,0);
  const recoveryMs=await until(async()=>await b.pixel(300,560)&&await b.pixel(360,600),'midstroke checkpoint');
  await a.mouse('mouseReleased',420,600,0);
  await until(async()=>(await strokes(a)).length===6 && (await strokes(b)).length===6,'offline edits merged');
  assert.deepEqual(await strokes(a),await strokes(b));
  for (const p of [a,b]) assert.doesNotMatch((await p.ev('banners')).join(' '),/подключил|отключил/i);
  // Discard the packet carrying the corner. A later packet reveals the hole,
  // which must be repaired even though the relay connection never closed.
  await b.ev(`{
    const link = [...d.hub.links].find(l => l.kind === 'relay');
    const receive = link.pipe.onmessage;
    link.pipe.onmessage = data => {
      if (typeof data === 'string' && JSON.parse(data).t === 'live' && window.dropNextInk) {
        window.dropNextInk = false;
        return;
      }
      receive(data);
    };
  }`);
  await a.mouse('mousePressed',600,310); await a.mouse('mouseMoved',670,310);
  await until(()=>b.pixel(635,310),'first leg');
  await b.ev('window.dropNextInk = true');
  await a.mouse('mouseMoved',670,400);
  await until(()=>b.ev('!window.dropNextInk'),'lost middle packet');
  await until(()=>b.pixel(670,350),'missing tail repaired while the pen rests',2500);
  await a.mouse('mouseMoved',740,400);
  await until(async()=>await b.pixel(670,350) && await b.pixel(700,400),'repaired missing corner');
  await a.mouse('mouseReleased',740,400,0);
  await until(async()=>(await strokes(b)).length===7,'repaired stroke committed');
  // Exercise the regular room URL with all external ICE/signalling blocked.
  for (const p of [a,b]) {
    await p.send('Page.addScriptToEvaluateOnNewDocument',{source:"window.RTCPeerConnection=class {constructor(){throw Error('direct transport disabled in test')}};"});
    await p.send('Page.navigate',{url:url.replace('?nopeer','')});
    await until(()=>p.ev('!!window.__doska && !!document.querySelector(".page.on")'),'reloaded room');
    await p.ev('void (window.d=__doska)');
  }
  await until(async()=>await via(a,'relay') && await via(b,'relay'),'automatic relay without WebRTC');
  // Model an ordered bottleneck AFTER the browser send buffer drains. Each side
  // sends 1.5 MB at 800 kB/s with 30 ms one-way latency, then begins writing.
  const pair=[a,b];
  await Promise.all(pair.map((p,i)=>p.ev(`{
    const ws=d.hub.relay.ws, send=ws.send.bind(ws);
    let flight=0;
    ws.send=data=>{
      flight=Math.max(performance.now(),flight)+(data.byteLength || data.length)/800;
      setTimeout(()=>{if(ws.readyState===1) send(data)},30+flight-performance.now());
    };
    window.clearLimit=()=>ws.send=send;
    d.act(()=>d.addItem({id:'bulk${i}',type:'rect',page:d.S.page,z:8,x:0,y:0,s:1,w:4,h:4,size:2,color:'#000',note:'x'.repeat(1500000)}));
  }`)));
  await sleep(220);
  const t0=Date.now();
  await Promise.all(pair.map(async(p,i)=>{
    await p.pen('mousePressed',620,540+i*60); await p.pen('mouseMoved',750,540+i*60);
  }));
  await until(async()=>await b.pixel(690,540)&&await a.pixel(690,600),'simultaneous live ink during sync');
  const busyMs=Date.now()-t0;
  console.log({busyMs});
  assert.ok(busyMs<650,'ink must overtake queued images');
  await Promise.all(pair.map((p,i)=>p.pen('mouseReleased',750,540+i*60)));
  await Promise.all(pair.map(async(p,i)=>{
    await until(()=>p.ev("d.items.get('bulk"+(1-i)+"')?.note.length===1500000"),'large document payload',20000);
    await p.ev("clearLimit();void 0");
  }));
  await until(async()=>(await strokes(a)).length===9 && (await strokes(b)).length===9,'two busy pens committed');
  assert.deepEqual(await strokes(a),await strokes(b));
  await b.ev('d.undo.undo()');
  await until(async()=>(await strokes(a)).length===8 && (await strokes(b)).length===8,'undo one pen');
  // Keep the pen down longer than the old inactivity threshold. At several
  // checkpoints read a point behind the tip, outside the shared cursor dot.
  await a.pen('mousePressed',190,200);
  const start = Date.now();
  for (let n=1;n<=80;n++) {
    const x=190+6*n;
    await a.pen('mouseMoved',x,200);
    if (n%10===0) {
      await until(()=>b.pixel(x-24,200),'growing stylus stroke');
      assert.equal(await b.ev("document.querySelector('.status').classList.contains('green')"),true);
      assert.equal((await strokes(b)).length,8);
    }
    await sleep(Math.max(0,start+n*100-Date.now()));
  }
  await a.pen('mouseReleased',670,200);
  await until(async()=>(await strokes(b)).length===9,'long stylus stroke committed');
  assert.deepEqual(await strokes(a),await strokes(b));
  // Sample a point behind the tip on every animation frame, across pen-up.
  const initialStrokes = new Set(await strokes(a));
  await a.pen('mousePressed',715,450);
  await a.pen('mouseMoved',780,450);
  await until(()=>a.pixel(746,450),'ink visible under moving pen');
  await a.ev(`window.inkFrames = []; window.sampleInk = () => {
    const sample = id => document.getElementById(id).getContext('2d').getImageData(746,450,1,1).data;
    inkFrames.push(sample('cv-over')[3] > 45 || sample('cv-main')[0] < 130);
    if (inkFrames.length < 12) requestAnimationFrame(sampleInk);
  }; sampleInk()`);
  await a.pen('mouseMoved',845,450);
  await a.pen('mouseReleased',845,450);
  await until(()=>a.ev('inkFrames.length===12'),'pen frame samples');
  assert.ok(await a.ev('inkFrames.every(Boolean)'),'no empty frame at pen-up');
  await until(async()=>(await strokes(b)).length===10,'eraser target synced');
  const eraseTarget=(await strokes(b)).find(id=>!initialStrokes.has(id));
  await a.ev("d.setTool('eraser');d.setTool('eraser')");
  await a.pen('mousePressed',780,417);
  await a.pen('mouseReleased',780,478);
  await until(()=>b.ev('!!d.items.get('+JSON.stringify(eraseTarget)+')?.cuts?.length'),'precise erase across pen-up');
  await a.ev("d.setTool('eraser')");
  await a.pen('mousePressed',746,417);
  await a.pen('mouseReleased',746,478);
  await until(async()=>(await strokes(b)).length===9,'whole stroke erased across pen-up');
  assert.deepEqual(await strokes(a),await strokes(b));
  await a.ev("d.setTool('pen')");
  // Hold back the moving part of a stroke until after pen-up and discard the
  // corresponding document update once. No other edit can trigger recovery.
  await b.ev(`{
    const pipe=[...d.hub.links].find(l=>l.kind==='relay').pipe, rx=pipe.onmessage;
    let tail;
    pipe.onmessage=data=>{
      if(typeof data==='string') {
        const o=JSON.parse(data);
        if(o.t==='live' && o.pts.length>3) { tail=data; return; }
        if(o.t==='liveEnd') {
          pipe.onmessage=rx;
          rx(data);
          if(tail) rx(tail);
          window.penUpSeen=true;
          return;
        }
      } else if(data[0]===2) return;
      rx(data);
    };
  }`);
  await a.pen('mousePressed',350,380); await a.pen('mouseMoved',470,380);
  await a.pen('mouseReleased',470,380);
  await until(()=>b.ev('!!window.penUpSeen'),'pen up arrived');
  await until(()=>b.pixel(410,380),'late points accepted after pen-up',1000);
  const repairMs=await until(async()=>(await strokes(b)).length===10,'last commit repair',1800);
  // Silent one-way outage: inbound traffic continues, but the browser thinks
  // writes succeed. Do not inject a close or trigger wake() from the test.
  await a.ev("window.dead=d.hub.relay.ws;dead.send=()=>{};void 0");
  await a.pen('mousePressed',400,415);await a.pen('mouseMoved',520,415);
  await b.pen('mousePressed',400,495);await b.pen('mouseMoved',520,495);
  await until(()=>a.pixel(460,495),'inbound still works');
  const stallStart=Date.now();
  await until(()=>a.ev("d.hub.status().delayed && !!document.querySelector('.status.yellow')"),'warning before reconnect',4000);
  await until(async()=>await a.ev("d.hub.relay.ws!==dead && !!document.querySelector('.status.green')") && await b.pixel(460,415),'stuck uplink replaced',3500);
  const stalledMs=Date.now()-stallStart;
  assert.ok(stalledMs<5000,'stalled route must recover during writing');
  await a.pen('mouseReleased',520,415);await b.pen('mouseReleased',520,495);
  await until(async()=>(await strokes(a)).length===12 && (await strokes(b)).length===12,'both reconnected pens saved');
  assert.deepEqual(await strokes(a),await strokes(b));
  console.log({repairMs,stalledMs});
  await a.ev(`d.act(()=>{for(let i=0;i<2000;i++){
    const [x,y]=d.toWorld(120+i%70*11,110+Math.floor(i/70)*4);
    d.addItem({id:'tile'+i,type:'rect',page:d.S.page,x,y,z:20+i,s:1,w:6,h:3,color:'#444',size:1});
  }})`);
  await until(()=>b.ev("d.items.has('tile1999')"),'populated board');
  await sleep(200);
  const frames=()=>Promise.all(pair.map(p=>p.ev('d.STATS.full')));
  const before=await frames(), samples=[];
  for(let n=0;n<10;n++){
    const x=160+65*n, y=315;
    const started=Date.now();
    await Promise.all(pair.map(async(p,i)=>{
      await p.pen('mousePressed',x,y+120*i);await p.pen('mouseMoved',x+40,y+120*i);
    }));
    await until(async()=>await b.pixel(x+20,y)&&await a.pixel(x+20,y+120),'both pens before lift',750);
    samples.push(Date.now()-started);
    await Promise.all(pair.map((p,i)=>p.pen('mouseReleased',x+40,y+120*i)));
  }
  await until(async()=>(await strokes(a)).length===32 && (await strokes(b)).length===32,'rapid simultaneous commits');
  assert.deepEqual(await strokes(a),await strokes(b));
  const redraws=(await frames()).map((n,i)=>n-before[i]);
  console.log({redraws,samples});
  assert.ok(redraws.every(n=>n<3),'disjoint strokes should not repaint the full sheet');
  // Cross in the same spot. Both overlays must be visible before release.
  await Promise.all(pair.map(async(p,i)=>{
    await p.pen('mousePressed',350,270+i*80);await p.pen('mouseMoved',510,350-i*80);
  }));
  await until(async()=>await a.pixel(390,330)&&await b.pixel(390,290),'crossed previews',800);
  await Promise.all(pair.map((p,i)=>p.pen('mouseReleased',510,350-i*80)));
  await until(async()=>(await strokes(a)).length===34 && (await strokes(b)).length===34,'crossed pens saved');
  const ordered=p=>p.ev("d.pageItems().filter(i=>i.type==='stroke').map(i=>[i.id,i.z,i.x,i.y,i.pts])");
  assert.deepEqual(await ordered(a),await ordered(b),'same stroke geometry and stack order');
  // The saved stroke and undo can overtake every preview on a slow route.
  await b.ev(`{
    const pipe=[...d.hub.links].find(l=>l.kind==='relay').pipe, rx=pipe.onmessage, held=[];
    pipe.onmessage=data=>{
      if(typeof data==='string' && ['live','inkSync','liveEnd'].includes(JSON.parse(data).t)) held.push(data);
      else rx(data);
    };
    window.deliverLate=()=>{pipe.onmessage=rx;held.forEach(rx);return held.length;};
  }`);
  await a.pen('mousePressed',600,270);await a.pen('mouseMoved',720,270);await a.pen('mouseReleased',720,270);
  await until(async()=>(await strokes(b)).length===35,'saved before preview');
  await a.ev('d.undo.undo()');
  await until(async()=>(await strokes(b)).length===34,'undo before preview');
  assert.ok(await b.ev('deliverLate()')>=2);
  await b.ev('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))');
  assert.equal(await b.pixel(660,270),false,'late preview must not resurrect undone ink');
  // Lose the first chunk twice and an independent acknowledgement. A retransmitted
  // duplicate must not leave a second incomplete transfer behind.
  await b.ev(`{
    const pipe=[...d.hub.links].find(l=>l.kind==='relay').pipe, rx=pipe.onmessage, tx=pipe.send;
    window.lostChunk=0;
    pipe.onmessage=data=>{
      if(data[0]===4 && new DataView(data.buffer,data.byteOffset).getUint16(5)===0){
        if(++window.lostChunk===2) pipe.onmessage=rx;
        return;
      }
      rx(data);
    };
    pipe.send=data=>{
      if(typeof data==='string' && JSON.parse(data).t==='chunkAck'){
        pipe.send=tx;window.lostAck=true;return;
      }
      tx(data);
    };
  }`);
  await a.ev("void d.act(()=>d.addItem({id:'repair',type:'rect',page:d.S.page,z:1,x:0,y:0,s:1,w:4,h:4,size:2,color:'#000',note:'y'.repeat(90000)}))");
  await until(()=>b.ev("window.lostChunk===2 && window.lostAck && d.items.get('repair')?.note.length===90000"),'chunk and ack recovery',5200);
  await until(async()=>await a.ev("[...d.hub.links].every(l=>!l.inFlight.size)") && await b.ev("[...d.hub.links].every(l=>!l.chunks.size)"),'queues drained',2500);
  // The pointer is a transient overlay in world coordinates, including when
  // one person has zoomed in. Holding still must keep it visible.
  await a.ev("document.querySelector('[aria-label=\"Указка\"]').click()");
  assert.equal(await a.ev('d.S.tool'),'laser');
  await b.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:360,deltaY:-90,deltaX:0,modifiers:2});
  const point=await a.ev('d.toWorld(600,380)');
  const remote=await b.ev('d.toScreen('+point.join(',')+').map(Math.round)');
  const laserAt=(p,x,y)=>p.ev(`(()=>{
    const ctx=document.querySelector('#cv-over').getContext('2d');
    const tip=ctx.getImageData(${x}-2,${y}-1,4,4).data;
    const grip=ctx.getImageData(${x}+7,${y}-11,5,5).data;
    return tip.some((r,i)=>i%4===0 && r>230 && tip[i+1]>80 && tip[i+2]<155 && tip[i+3]>220)
      && grip.some((r,i)=>i%4===0 && r<85 && grip[i+1]<96 && grip[i+2]<126 && grip[i+3]>220);
  })()`);
  const itemCount=await b.ev('d.items.size');
  await a.mouse('mouseMoved',600,380,0);
  await until(async()=>await laserAt(a,600,380)&&await laserAt(b,...remote),'pointer on both screens');
  await sleep(2300);
  assert.equal(await laserAt(b,...remote),true);
  await a.mouse('mouseMoved',625,395,0);
  const second=await a.ev('d.toWorld(625,395)');
  const tip=await b.ev('d.toScreen('+second.join(',')+').map(Math.round)');
  await until(async()=>await laserAt(b,...tip)&&!await laserAt(b,...remote),'pointer follows without drawing');
  const middleWorld=await a.ev('d.toWorld(600,395)');
  const middleRemote=await b.ev('d.toScreen('+middleWorld.join(',')+').map(Math.round)');
  await a.mouse('mousePressed',575,395);
  await a.mouse('mouseMoved',625,395);
  await a.mouse('mouseReleased',625,395,0);
  await until(async()=>await a.pixel(600,395) && await b.pixel(...middleRemote),'glowing trail on both boards');
  await until(async()=>!await a.pixel(600,395) && !await b.pixel(...middleRemote),'trail fades on both boards');
  assert.ok(await laserAt(b,...tip),'pointer remains after release');
  await a.ev("document.querySelector('[aria-label=\"Указка\"]').click()");
  await until(async()=>!await laserAt(b,...tip),'pointer toggled off');
  assert.equal(await a.ev('d.S.tool'),'pen');
  const u = type => a.send('Input.dispatchKeyEvent',{type, key:'г',code:'KeyU',windowsVirtualKeyCode:85});
  await u('keyDown');
  await until(async()=>await laserAt(b,...tip),'show at resting cursor using Russian layout');
  await sleep(250); await u('keyUp');
  assert.equal(await a.ev('d.S.tool'),'pen');
  await until(async()=>!await laserAt(b,...tip),'release U restores pen and hides laser');
  await u('keyDown'); await u('keyUp');
  assert.equal(await a.ev('d.S.tool'),'laser');
  await a.mouse('mouseMoved',16,18,0);
  await until(async()=>!await laserAt(b,...tip),'leave board while pointing');
  await u('keyDown'); await u('keyUp');
  assert.equal(await a.ev('d.S.tool'),'pen');
  assert.equal(await b.ev('d.items.size'),itemCount);
  // Open the normal picker from the real mouse menu, both on clean canvas and over an object.
  await a.send('Page.setInterceptFileChooserDialog',{enabled:true});
  const png=await a.ev("(()=>{const c=document.createElement('canvas');c.width=64;c.height=48;const cx=c.getContext('2d');cx.fillRect(0,0,64,48);return c.toDataURL().split(',')[1]})()");
  const pdf=(await a.send('Page.printToPDF',{pageRanges:'1'})).data;
  const label='Вставить изображение или PDF…', filter='image/*,application/pdf,.pdf';
  for (const [filename,data,x,y] of [
    ['board.png',png,485,415],
    ['lesson.pdf',pdf,505,435]
  ]) {
    const world=await a.ev(`d.toWorld(${x},${y})`);
    const before=await a.ev("d.items.size");
    for (const [type,buttons] of [['mousePressed',2],['mouseReleased',0]]) {
      await a.send('Input.dispatchMouseEvent',{type,button:'right',buttons,x,y,clickCount:1});
    }
    const button=await a.ev(`[...document.querySelectorAll('.pop .mi')].find(e=>e.textContent===${JSON.stringify(label)})?.getBoundingClientRect().toJSON()`);
    assert.ok(button,label);
    assert.equal(await a.ev(`document.elementFromPoint(${x},${y}).closest('button')?.textContent`),'Быстрые инструменты');
    const menu=await a.ev("document.querySelector('.pop').getBoundingClientRect().toJSON()");
    assert.ok(Math.abs(menu.left-Math.max(8,Math.min(x-menu.width/2,1000-menu.width-8)))<1);
    await a.mouse('mousePressed',button.x+20,button.y+button.height/2);
    await a.mouse('mouseReleased',button.x+20,button.y+button.height/2,0);
    const selector='input[type=file][accept="'+filter+'"]';
    const {root}=await a.send('DOM.getDocument');
    const {nodeId}=await a.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    assert.ok(nodeId,'picker filter '+filter);
    const file=path.join(profiles[0],filename);
    await fs.writeFile(file,Buffer.from(data,'base64'));
    await a.send('DOM.setFileInputFiles',{nodeId,files:[file]});
    await until(async()=>await a.ev('d.items.size')===before+1,filename+' inserted');
    await until(()=>b.ev(`[...d.items.values()].some(i=>i.type==='image' && Math.abs(i.x-(${world[0]}))<0.01 && Math.abs(i.y-(${world[1]}))<0.01)`),filename+' at click position on peer');
  }
  await a.send('Emulation.setDeviceMetricsOverride',{width:1920,height:840,deviceScaleFactor:1,mobile:false});
  await until(()=>a.ev("Math.abs(document.querySelector('.toolbar').getBoundingClientRect().top-document.querySelector('.tl').offsetTop)<1"),'single header row');
  await a.ev("document.querySelector('.tl button').click()");
  await a.ev("{const s=document.querySelector('#panel-size'); s.value=125;s.dispatchEvent(new Event('input'));s.dispatchEvent(new Event('change'))}");
  assert.equal(await a.ev("JSON.parse(localStorage.getItem('doska:prefs')).panelScale"),125);
  const header = () => a.ev(`(() => {
    const [left, middle, right] = ['.tl', '.toolbar', '.tr'].map(s => document.querySelector(s));
    const l = left.getBoundingClientRect(), m = middle.getBoundingClientRect(), r = right.getBoundingClientRect();
    return { left: getComputedStyle(left).flexDirection, right: getComputedStyle(right).flexDirection,
      sameRow: m.top === l.top && m.top === r.top, separate: l.right + 7 <= m.left && m.right + 7 <= r.left,
      centered: Math.abs(m.left+m.width/2-innerWidth/2)<1,
      width: m.width, height: m.height, railWidth: l.width, railHeight: l.height, overflow: middle.scrollWidth - middle.clientWidth,
      fullPalette: Array.from(middle.querySelectorAll('.colors button')).filter(e => {
        const c = e.getBoundingClientRect(); return c.width > 0 && c.left >= m.left && c.right <= m.right;
      }).length,
      smallestTool: Math.min(...Array.from(middle.querySelectorAll('.tbtn:not(.cur-color)'), e=>e.getBoundingClientRect().width)) };
  })()`);
  const scales = Array.from({length:21}, (_,i)=>75+i*5);
  for (const width of [1920, 1440, 1280, 1151, 1150, 879, 721, 720, 601, 600, 390, 320]) {
    await a.send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
    await until(()=>a.ev(`document.querySelector('#cv-over').width===${width}`),'viewport resize '+width);
    for (const scale of [...scales,105,100,95,75]) {
      await a.ev(`{const s=document.querySelector('#panel-size'); s.value=${scale};s.dispatchEvent(new Event('input'))}`);
      const state=await header();
      const direction=scale>=105 || width<=720?'column':'row';
      assert.equal(state.left,direction,JSON.stringify({width,scale,state})); assert.equal(state.right,direction);
      assert.ok(state.centered && state.sameRow && state.separate && state.width>=88 && state.smallestTool>=44, JSON.stringify({width,scale,state}));
      if(width>=1440) assert.ok(state.overflow<=1 && state.fullPalette===8, JSON.stringify({width,scale,state}));
      assert.ok(state.fullPalette===0 || state.fullPalette===8, JSON.stringify({width,scale,state}));
      assert.ok(state.height<=86,JSON.stringify({width,scale,state}));
      if(direction==='column') assert.ok(state.railWidth<=92 && state.railHeight<350,JSON.stringify({width,scale,state}));
    }
  }
  await a.ev("document.querySelector('.board-title-action').click(); document.querySelector('.title-inp').value='Алгебра и геометрия — подготовка к уроку'; document.querySelector('.pop .primary').click(); for(let i=0;i<11;i++) document.querySelector('.tl .add').click()");
  await a.ev("document.querySelector('.tl button').click()");
  for (const width of [1440,1151,1150,879,721,720,390,320]) {
    await a.send('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:2,mobile:false});
    await until(()=>a.ev(`document.querySelector('#cv-over').width===${width*2}`),'viewport resize at double density '+width);
    for (const scale of [95,100,105,175]) {
      await a.ev(`{const s=document.querySelector('#panel-size'); s.value=${scale};s.dispatchEvent(new Event('input'))}`);
      const state=await header();
      assert.ok(state.centered && state.sameRow && state.separate,JSON.stringify({width,scale,state}));
      const sheet=await a.ev("(()=>{const e=document.querySelector('.pages'), a=e.querySelector('.on'); return {strip:e.clientWidth, tab:a.offsetWidth, count:e.childElementCount}})()");
      assert.ok(sheet.strip>=Math.min(sheet.tab,44) && sheet.count>=12,JSON.stringify({width,scale,sheet}));
    }
  }
  await a.ev("document.querySelector('.tr').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  const wheelPoint=await a.ev("(()=>{const r=document.querySelector('.toolbar').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await a.send('Input.dispatchMouseEvent',{type:'mouseWheel',...wheelPoint,deltaX:0,deltaY:5000});
  await until(()=>a.ev("document.querySelector('.toolbar').scrollLeft>0"),'scroll tools on narrow screen');
  const swatch=await a.ev("(()=>{const r=document.querySelector('.toolbar .cur-color').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
  await a.mouse('mousePressed',...swatch); await a.mouse('mouseReleased',...swatch,0);
  const lastColour=await a.ev("(()=>{const btns=[...document.querySelectorAll('.pal-pop .cbtn')];return btns.length===8 && btns.every(b=>{const r=b.getBoundingClientRect();return r.width>=44 && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b}) && btns.at(-1).getBoundingClientRect().toJSON()})()");
  assert.ok(lastColour,'all eight colours can be clicked in the palette');
  await a.mouse('mousePressed',lastColour.x+lastColour.width/2,lastColour.y+lastColour.height/2);
  await a.mouse('mouseReleased',lastColour.x+lastColour.width/2,lastColour.y+lastColour.height/2,0);
  assert.equal(await a.ev("document.querySelector('.toolbar .swatch').style.getPropertyValue('--c')"),'#ffffff');
  // Use browser pen events (including capture and compatibility clicks), not
  // dispatched DOM events. A flick must scroll after lift without selecting.
  await a.send('Emulation.setDeviceMetricsOverride',{width:1920,height:840,deviceScaleFactor:1,mobile:false});
  await until(()=>a.ev("document.querySelector('#cv-over').width===1920"),'pen test viewport');
  async function setPanelScale(scale) {
    await a.ev(`{document.querySelector('.tl button').click();const s=document.querySelector('#panel-size');s.value=${scale};s.dispatchEvent(new Event('input'))}`);
    await a.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
    await a.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
  }
  async function flick(selector, horizontal) {
    const prop=horizontal?'scrollLeft':'scrollTop';
    const rect=await a.ev(`(()=>{const e=document.querySelector('${selector}');e.${prop}=0;return e.getBoundingClientRect().toJSON()})()`);
    const x=rect.x+rect.width*(horizontal ? .78 : .4), y=rect.y+rect.height*(horizontal ? .5 : .8);
    await a.pen('mousePressed',x,y);
    for(let n=1;n<=4;n++) {
      await sleep(12);
      await a.pen('mouseMoved',x-(horizontal?n*10:0),y-(horizontal?0:n*10));
    }
    const atLift=await a.ev(`document.querySelector('${selector}').${prop}`);
    assert.ok(atLift>12,selector+' pen moved the list');
    await a.pen('mouseReleased',x-(horizontal?40:0),y-(horizontal?0:40));
    await until(()=>a.ev(`document.querySelector('${selector}')?.${prop}>${atLift+2}`),selector+' momentum');
  }
  await setPanelScale(100);
  const strip=await a.ev("(()=>{const s=document.querySelector('.pages');s.scrollLeft=0;return s.getBoundingClientRect().toJSON()})()");
  await a.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:strip.x+strip.width/2,y:strip.y+strip.height/2,deltaX:0,deltaY:120});
  await until(()=>a.ev("document.querySelector('.pages').scrollLeft>0"),'scroll sheet tabs with mouse wheel');
  async function checkPageArrows(prop) {
    const active=await a.ev('d.S.page');
    await a.ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    await a.ev(`document.querySelector('.pages').scrollTo({left:0,top:0,behavior:'instant'})`);
    await until(()=>a.ev("!document.querySelector('.page-arrow.next').disabled"),'forward arrow available');
    const target=await a.ev(`(()=>{const e=document.querySelector('.pages');return '${prop}'==='scrollTop'
      ? Math.min(e.clientHeight,e.scrollHeight-e.clientHeight) : Math.min(e.clientWidth,e.scrollWidth-e.clientWidth)})()`);
    assert.ok(target>4);
    await a.ev("document.querySelector('.page-arrow.next').click()");
    await until(()=>a.ev(`document.querySelector('.pages').${prop}>=${target}-1`),'forward scroll '+prop);
    await a.ev("document.querySelector('.page-arrow.prev').click()");
    await until(()=>a.ev(`document.querySelector('.pages').${prop}<=1`),'reverse scroll '+prop);
    assert.equal(await a.ev('d.S.page'),active);
  }
  await checkPageArrows('scrollLeft');
  const activeSheet=await a.ev('d.S.page');
  await flick('.pages',true);
  assert.equal(await a.ev('d.S.page'),activeSheet);
  await setPanelScale(105);
  await checkPageArrows('scrollTop');
  await flick('.pages',false);
  assert.equal(await a.ev('d.S.page'),activeSheet);
  await a.ev("document.querySelector('.toolbar [data-grp=shapes]').click()");
  const shape=await a.ev('d.S.tool');
  await flick('.fig-scroll',false);
  assert.equal(await a.ev('d.S.tool'),shape);
  const target=await a.ev("(()=>{const s=document.querySelector('.fig-scroll'),r=s.getBoundingClientRect();return [...s.querySelectorAll('button')].map(b=>b.getBoundingClientRect()).find(b=>b.top>=r.top && b.bottom<=r.bottom).toJSON()})()");
  await a.pen('mousePressed',target.x+target.width/2,target.y+target.height/2);
  await a.pen('mouseReleased',target.x+target.width/2,target.y+target.height/2);
  await until(()=>a.ev("!document.querySelector('.fig-scroll')"),'tap a figure after a flick');
  await a.send('Emulation.setDeviceMetricsOverride',{width:920,height:420,deviceScaleFactor:1,mobile:false});
  await until(()=>a.ev("document.querySelector('#cv-over').height===420"),'short viewport');
  await a.ev("document.querySelector('.tl button').click()");
  await flick('.pop',false);
  assert.ok(await a.ev("!!document.querySelector('#panel-size')"),'flick kept menu open');
  await a.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  await a.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
  for (const [type,buttons] of [['mousePressed',2],['mouseReleased',0]]) {
    await a.send('Input.dispatchMouseEvent',{type,button:'right',buttons,x:12,y:402,clickCount:1});
  }
  const edgeMenu=await a.ev("document.querySelector('.pop').getBoundingClientRect().toJSON()");
  assert.ok(edgeMenu.left>=0 && edgeMenu.top>=0 && edgeMenu.bottom<=420,'menu inside screen near corner');
  assert.equal(await a.ev("document.elementFromPoint(12,402).closest('button')?.textContent"),'Быстрые инструменты');
  await a.mouse('mousePressed',12,402);
  await a.mouse('mouseReleased',12,402,0);
  await until(()=>a.ev("!!document.querySelector('.radial')"),'quick tools open without moving the mouse');
  const eye = '.tr button[aria-pressed]';
  await b.ev(`document.querySelector('${eye}').click()`);
  assert.ok(await b.ev('d.S.follow'), 'eye enables following the other participant');
  await b.ev(`document.querySelector('${eye}').click()`);
  assert.equal(await b.ev('d.S.follow'),null);
  assert.deepEqual(errors,[]);
  console.log({directMs,backupMs,recoveryMs,committed:34,bulkBytes:3000000,chromeErrors:errors.length});
} finally {
  for(const ws of sockets)ws.close();
  for(const p of children)p.kill();
  server.closeAllConnections();server.close();db.close();
  profiles.push(root);
  for(const d of profiles) await fs.rm(d,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}

