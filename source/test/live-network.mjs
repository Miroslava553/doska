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
  const primary=async kind=>(await Promise.all([a,b].map(p=>p.ev("d.hub.status().peers[0]?.primary")))).every(k=>k===kind);
  await until(()=>primary('relay'),'relay wins over earlier direct connection');
  // Count actual board data, not just status flags. Keep the standby connected.
  for(const p of [a,b]) await p.ev(`{
    window.sentInk={relay:0,manual:0};
    window.sentDoc={relay:0,manual:0};
    for (const l of d.hub.links) if(l.kind!=='tab'){
      const send=l.pipe.send;
      l.pipe.send=data=>{
        if(typeof data==='string' && ['live','inkSync'].includes(JSON.parse(data).t))sentInk[l.kind]++;
        if(data[0]===2)sentDoc[l.kind]++;
        send(data);
      };
      if(l.kind==='manual'){
        const receive=l.pipe.onmessage;
        l.pipe.onmessage=data=>setTimeout(()=>{if(l.alive)receive(data)},850);
        window.restoreDirect=()=>{l.pipe.onmessage=receive};
      }
    }
  }`);
  await Promise.all([a.mouse('mousePressed',220,310),b.mouse('mousePressed',220,450)]);
  await Promise.all([a.mouse('mouseMoved',350,310),b.mouse('mouseMoved',350,450)]);
  const relayMs=await until(async()=>await b.pixel(275,310)&&await a.pixel(275,450),'simultaneous ink on relay',750);
  await Promise.all([a.mouse('mouseMoved',420,310),b.mouse('mouseMoved',420,450)]);
  await until(async()=>await b.pixel(389,310)&&await a.pixel(389,450),'growing preview');
  await sleep(900);
  for(const p of [a,b]){
    assert.ok(await p.ev('sentInk.relay>0 && sentInk.manual===0 && sentDoc.manual===0'),'no duplicate application data');
    await p.ev('restoreDirect()');
  }
  // Server pongs still work. Only one encrypted direction is silently lost.
  await a.ev(`{
    const ws=d.hub.relay.ws, send=ws.send.bind(ws);
    ws.send=data=>{if(typeof data==='string')send(data)};
    window.restoreRelay=()=>{ws.send=send;return d.hub.relay.ws===ws};
    d.doc.getMap('routes').set('during-loss',1);
  }`);
  await a.mouse('mouseMoved',470,310);
  const failoverMs=await until(()=>primary('manual'),'both boards promote direct channel',3200);
  await until(async()=>await b.pixel(451,310) && await b.ev("d.doc.getMap('routes').get('during-loss')===1"),'recover held pen and missing edit',1800);
  await b.mouse('mouseMoved',475,450);
  await until(()=>a.pixel(451,450),'reverse ink via direct connection',750);
  for(const p of [a,b]) assert.ok(await p.ev('sentInk.manual>0'));
  assert.ok(await a.ev('restoreRelay()'));
  const returnMs=await until(()=>primary('relay'),'switch back to stable relay',3500);
  for(const p of [a,b]) await p.ev('sentInk.manual=sentDoc.manual=sentDoc.relay=0');
  console.log({failoverMs,returnMs});
  await Promise.all([a.mouse('mouseReleased',420,310,0),b.mouse('mouseReleased',420,450,0)]);
  const strokes=p=>p.ev("Array.from(d.items.values()).filter(i=>i.type==='stroke').map(i=>i.id).sort()");
  await until(async()=>(await strokes(a)).length===3 && (await strokes(b)).length===3,'three committed strokes');
  assert.deepEqual(await strokes(a),await strokes(b));
  for(const p of [a,b]) assert.ok(await p.ev('sentDoc.relay>0 && sentDoc.manual===0 && sentInk.manual===0'),'commits return to relay');
  // An explicit WebSocket close should switch immediately and not need a timeout.
  await a.ev("d.hub.relay.ws.close()");
  await until(()=>primary('manual'),'socket close switches to direct',1200);
  await until(()=>primary('relay'),'reconnected relay wins again',5000);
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
  await checkLoss(a,b);
  await checkIdle(a,b);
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
  await checkSelection(await browser());
  await checkGuestHome(await browser());
  await checkFillZoom(await browser());
  assert.deepEqual(errors,[]);
  console.log({directMs,relayMs,recoveryMs,committed:34,bulkBytes:3000000,chromeErrors:errors.length});
} finally {
  for(const ws of sockets)ws.close();
  for(const p of children)p.kill();
  server.closeAllConnections();server.close();db.close();
  profiles.push(root);
  for(const d of profiles) await fs.rm(d,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}

async function checkIdle(a,b) {
  const both=code=>Promise.all([a,b].map(p=>p.ev(code)));
  const green=async()=> (await both("!!document.querySelector('.status.green') && d.hub.status().peers.length===1")).every(Boolean);
  await until(green,'connected before idle test');
  // Simulate missing just the initial identity, while encrypted traffic flows.
  await a.ev("window.route=()=>[...d.hub.links].find(l=>l.kind==='relay');route().remote=null; d.hub.emitStatus()");
  assert.equal(await green(),false);
  const helloMs=await until(green,'recover missing hello without an edit',4500);
  // A hidden browser can still process incoming events when its own periodic
  // timers are throttled. Its partner must not infer a disconnection.
  await b.ev("Object.defineProperty(document,'hidden',{value:true,configurable:true});d.hub.lastPeerPing=Date.now()+60000;void 0");
  await sleep(10000);
  assert.ok(await green(),'hidden peer replies without its own heartbeat timer');
  assert.ok(await a.ev('Date.now()-route().lastRx<4000'));
  await b.ev("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))");
  // Keep the server pongs alive but interrupt both encrypted directions for
  // longer than the old 20s timeout. Do not write, click or wake either tab.
  await both(`{
    const ws=d.hub.relay.ws, send=ws.send.bind(ws);
    ws.send=data=>{if(typeof data==='string')send(data)};
    window.restoreIdle=()=>{ws.send=send;return d.hub.relay.ws===ws};
  }`);
  await sleep(23000);
  assert.deepEqual(await both("d.hub.status().delayed && !!document.querySelector('.status.yellow')"),[true,true]);
  assert.deepEqual(await both('restoreIdle()'),[true,true]);
  const idleRecoveryMs=await until(green,'both peers recover while idle',4500);
  console.log({helloMs,idleRecoveryMs});
}

async function checkLoss(a,b) {
  // Hide a saved object in a temporary eraser preview, then lose the only
  // route before a commit or cancellation. Read the actual painted canvas.
  const visible=()=>b.ev("(()=>{const c=document.querySelector('#cv-main');const p=c.getContext('2d').getImageData(522,223,1,1).data;return p[0]>215 && p[1]<40})()");
  await a.ev(`{const [x,y]=d.toWorld(500,200);d.act(()=>d.addItem({id:'probe',type:'rect',page:d.S.page,x,y,w:70,h:50,s:1,z:5000,color:'#ff0000',size:4,fill:true,fo:1}))}`);
  await until(visible,'probe visible',1800);
  await a.ev("d.hub.broadcast({t:'pv',id:d.hub.me.id,page:d.S.page,hid:['probe']})");
  await until(async()=>!await visible(),'temporary eraser');
  await a.ev('d.hub.relay.ws.close()');
  await until(()=>b.ev("!d.remotePv.size"),'preview released');
  await until(visible,'object restored after lost eraser preview',900);
  await until(()=>b.ev("d.hub.status().peers.some(p=>p.via.includes('relay'))"),'new pipe');
  await sleep(600);
  // Drop the final save or delete, even when nothing else is written.
  const drop=()=>b.ev(`{
    const pipe=[...d.hub.links].find(l=>l.kind==='relay').pipe, old=pipe.onmessage;
    window.dropped=false;
    pipe.onmessage=data=>{
      if(data[0]===2){pipe.onmessage=old;window.dropped=true;return;}
      old(data);
    };
  }`);
  await drop();
  await a.ev("void d.act(()=>d.doc.getMap('items').get('probe').set('size',10))");
  const lostSave=await until(()=>b.ev("dropped && d.items.get('probe')?.size===10"),'lost final update',2300);
  await drop();
  await a.ev("void d.act(()=>d.doc.getMap('items').delete('probe'))");
  const lostDelete=await until(()=>b.ev("dropped && !d.items.has('probe')"),'lost final deletion',2300);
  console.log({lostSave,lostDelete});
}

// Keep clipboard and downloads inside the test profile. Check actual PNG pixels.
async function checkSelection(a) {

  const tap=async selector=>{
    const xy=await a.ev(`(()=>{const e=document.querySelector('${selector}');if(!e)return;const r=e.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return [x,y,e.contains(document.elementFromPoint(x,y))]})()`);
    assert.ok(xy?.[2],selector+' inaccessible '+JSON.stringify(xy));
    await a.mouse('mousePressed',xy[0],xy[1]);await a.mouse('mouseReleased',xy[0],xy[1],0); await sleep(100);
  };
  const esc=async()=>{for(const type of ['keyDown','keyUp'])await a.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape'});await sleep(100);};
  const menu='.selection-details';
  await a.ev(`{
    window.copies=[];window.downloads=[];
    Object.defineProperty(navigator,'clipboard',{value:{write:async ([data])=>{
      window.native=await (await data.getType('text/html')).text();
      if(data.types.includes('text/plain')) {window.plain=await (await data.getType('text/plain')).text();return;}
      const img=await createImageBitmap(await data.getType('image/png'));
      const c=document.createElement('canvas'),cx=c.getContext('2d');
      cx.drawImage(img,0,0);
      copies.push([img.width,img.height,...cx.getImageData(1,1,1,1).data]);
    }}});
    HTMLAnchorElement.prototype.click=function(){downloads.push(this.download)};
    d.setTool('select',{noToggle:true});
  }`);
  const view=()=>a.ev('JSON.stringify(d.S.view)');
  const initial=await view();
  for(const x of [1,999]){await a.mouse('mouseMoved',x,320,0);await sleep(450);assert.equal(await view(),initial);}
  await a.mouse('mousePressed',350,340);await a.mouse('mouseMoved',999,360);await sleep(450);
  assert.equal(await view(),initial);await a.mouse('mouseReleased',999,360,0);
  await a.ev(`{
    const c=document.createElement('canvas');c.width=300;c.height=200;
    const cx=c.getContext('2d');cx.fillStyle='#ff7700';cx.fillRect(0,0,300,200);
    cx.fillStyle='#34bbee';cx.fillRect(0,0,20,20);
    const [x,y]=d.toWorld(350,265);
    d.act(()=>d.addItem({id:'task',page:d.S.page,x,y,w:300,h:200,s:1,z:1,type:'image',src:c.toDataURL()}));
  }`);
  await sleep(320);
  await a.mouse('mousePressed',500,355);await a.mouse('mouseReleased',500,355,0);await sleep(120);
  await tap(menu);await tap(menu);assert.ok(!await a.ev("document.querySelector('.selection-more')!==null"));
  await tap(menu);await esc();assert.equal(await a.ev('d.S.sel.size'),1);
  const copy=async()=>{
    const count=await a.ev('d.items.size');
    await tap(menu);
    const entry='.selection-more button:first-child';
    assert.equal(await a.ev("document.querySelector('"+entry+"').textContent.trim()"),'Копировать');
    await tap(entry);
    assert.equal(await a.ev('d.items.size'),count,'clipboard copy must not duplicate');
  };
  const plus='[data-scale=up]',minus='[data-scale=down]';
  await tap('.selbar .duplicate-selection');
  assert.ok(await a.ev(`(()=>{
    const original=d.items.get('task'), clone=d.items.get([...d.S.sel][0]);
    return d.items.size===2 && clone.id!=='task' && clone.src===original.src &&
      clone.x===original.x+24 && clone.y===original.y+24 && !window.native && !copies.length;
  })()`),'two squares create an offset duplicate without clipboard access');
  await a.ev('d.undo.undo();void 0');await sleep(150);
  assert.equal(await a.ev('d.items.size'),1);
  await a.mouse('mousePressed',500,355);await a.mouse('mouseReleased',500,355,0);await sleep(150);
  const center=sel=>a.ev("(()=>{const r=document.querySelector('"+sel+"').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
  const size=()=>a.ev("d.items.get('task').s");
  await tap(plus);assert.equal(await size(),1.25);
  await tap(minus);assert.equal(await size(),1);
  const stack=await a.ev('d.undo.undoStack.length');
  const [x,y]=await center(plus);
  await a.mouse('mousePressed',x,y);
  await until(()=>a.ev('d.S.ov?.k>1.4'),'continuous scaling',1500);
  assert.equal(await size(),1);
  await a.mouse('mouseReleased',x+70,y,0);
  assert.ok(await size()>1.4);
  assert.equal(await a.ev('d.undo.undoStack.length'),stack+1);
  await a.ev('d.undo.undo();void 0'); await sleep(130);
  assert.equal(await size(),1);
  const [u,v]=await center(minus);
  await a.pen('mousePressed',u,v);await sleep(550);
  assert.ok(await a.ev('d.S.ov?.k<0.92'));
  await a.ev("window.dispatchEvent(new Event('blur'))");
  await a.pen('mouseReleased',u,v);
  assert.equal(await size(),1);
  assert.ok(await a.ev('!d.S.ov'));
  await tap(menu);
  assert.equal(await a.ev("document.querySelectorAll('.selection-more button').length"),2);
  await esc();await copy();
  await until(()=>a.ev('window.native?.includes("task")'),'editable data');
  await tap(menu);await tap('.selection-more button:last-child');
  await until(()=>a.ev('downloads.length===1'),'PNG downloaded');
  assert.ok(await a.ev("d.items.size===1&&d.S.sel.has('task')"));
  await a.mouse('mousePressed',500,355);await a.mouse('mouseMoved',1,335);await sleep(420);
  assert.equal(await view(),initial);await a.mouse('mouseReleased',1,335,0);
  await a.ev("d.undo.undo();void 0");await sleep(150);
  await a.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await sleep(300);
  await a.ev("d.act(()=>{const [x,y]=d.toWorld(50,530);const it=d.doc.getMap('items').get('task');it.set('x',x);it.set('y',y)});void 0");
  await sleep(150);
  await a.mouse('mousePressed',165,624);await a.mouse('mouseReleased',165,624,0);await sleep(150);
  await tap(menu);
  assert.ok(await a.ev("(()=>{const r=document.querySelector('.selection-more').getBoundingClientRect();return r.left>=0 && r.right<=390 && r.top>=0 && r.bottom<=844})()"));
  await esc();
  const touch=async(type,x,y)=>a.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
  const [mx,my]=await center(minus);
  await touch('touchStart',mx,my);await sleep(620);await touch('touchEnd');
  assert.ok(await size()<0.8);
  await a.ev("d.undo.undo();void 0");assert.equal(await size(),1);
  const paste=async (x,y,selector='.paste-here')=>{
    for (const type of ['mousePressed','mouseReleased']) await a.send('Input.dispatchMouseEvent',{type,x,y,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
    await sleep(120); await tap(selector);
  };
  await a.ev(`navigator.clipboard.read=async()=>[new ClipboardItem({'text/plain':new Blob(['Пример'],{type:'text/plain'})})];void 0`);
  await paste(145,290);
  const last=()=>a.ev("(()=>{const it=d.items.get([...d.S.sel][0]);return [it.type,...d.toScreen(it.x,it.y).map(Math.round)]})()");
  assert.deepEqual(await last(),['text',145,290]);
  await copy();
  assert.equal(await a.ev('plain'),'Пример');
  await a.ev(`navigator.clipboard.read=async()=>[new ClipboardItem({'image/png':await (await fetch(d.items.get('task').src)).blob()})];void 0`);
  await paste(180,620);
  await until(async()=> (await last())[0]==='image','image pasted');
  assert.deepEqual(await last(),['image',180,620]);
  await a.ev('window.reads=0;navigator.clipboard.read=async()=>{reads++;throw Error("denied")};void 0');
  await paste(125,215);
  assert.equal(await a.ev('reads'),1);
  await a.mouse('mouseMoved',260,400,0);
  await a.ev(`{const dt=new DataTransfer();dt.setData('text/plain','Ctrl+V');window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt}));}`);
  assert.deepEqual(await last(),['text',125,215]);
  await esc();
  // The side controls must not cover an action on a large worksheet.
  await a.ev(`{
    const m=d.doc.getMap('items').get('task');
    const [x,y]=d.toWorld(-60,-80);
    d.act(()=>{m.set('x',x);m.set('y',y);m.set('w',1200);m.set('h',1600);});
  }`);
  await sleep(150);
  await a.mouse('mousePressed',80,475);await a.mouse('mouseReleased',80,475,0);await sleep(150);
  assert.ok(await a.ev("d.S.sel.size===1 && d.S.sel.has('task')"));
  await copy();
  await until(()=>a.ev('native.includes("1600")'),'large worksheet');
  await a.send('Emulation.setDeviceMetricsOverride',{width:1200,height:840,deviceScaleFactor:1,mobile:false});
  await a.ev(`{
    const [x,y]=d.toWorld(400,370);
    d.act(()=>{
      d.addItem({id:'rectangle',page:d.S.page,x,y,w:160,h:90,s:1,z:80,size:3,type:'rect',color:'#3366ff'});
      d.addItem({id:'ink',page:d.S.page,x:x+30,y:y+20,s:1,z:81,size:3,type:'stroke',kind:'pen',v:2,color:'#1133ff',pts:[0,0,50,400,0,50]});
    });
    d.S.sel=new Set(['ink','rectangle']);d.setTool('select',{noToggle:true});
  }`);
  await sleep(220);
  await copy();
  await until(()=>a.ev('native.includes("rectangle") && copies.at(-1)?.[0]<800'),'vector selection');
  assert.equal(await a.ev('copies.at(-1).at(-1)'),0,'transparent outside ink');
  const html=await a.ev('native');
  assert.ok(!html.includes('task')&&!html.includes('_path'));
  await a.send('Page.navigate',{url:url.replace(room,'zzzz-yyyy-xxxx')});
  await sleep(450);
  await until(()=>a.ev("window.__doska && !window.d && !!document.querySelector('.page.on')"),'new room');
  await a.ev("window.d=__doska;window.html="+JSON.stringify(html)+";Object.defineProperty(navigator,'clipboard',{value:{read:async()=>[new ClipboardItem({'text/html':new Blob([html],{type:'text/html'})})]}});void 0");
  await paste(420,400);
  const types=()=>a.ev("[...d.S.sel].map(id=>d.items.get(id).type)");
  assert.deepEqual(await types(),['rect','stroke']);
  assert.ok(await a.ev("!d.items.has('rectangle') && !d.items.has('ink')"));
  const [px,py]=await center(plus);
  await a.pen('mousePressed',px,py);await sleep(620);await a.pen('mouseReleased',px,py);
  assert.ok(await a.ev("d.items.get([...d.S.sel][0]).w>200"));
  await a.ev("d.undo.undo();void 0");
  assert.equal(await a.ev("d.items.get([...d.S.sel][0]).w"),160);
  await a.ev(`{const dt=new DataTransfer();dt.setData('text/html',html);window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt}));}`);
  assert.deepEqual(await types(),['rect','stroke']);
  assert.equal(await a.ev('d.items.size'),4);
  // Standard keyboard copy preserves the model too. Corrupt geometry must not
  // leave a partial insertion or prevent the next paint.
  await a.ev(`{
    const dt=new DataTransfer();
    window.dispatchEvent(new ClipboardEvent('copy',{clipboardData:dt,cancelable:true}));
    window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt}));
    const bad=new DataTransfer();
    bad.setData('text/plain','doska-items:'+JSON.stringify([{x:0,y:0,type:'poly',pts:[null]}]));
    window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:bad}));
  }`);
  assert.equal(await a.ev('d.items.size'),6);
  assert.deepEqual(await types(),['rect','stroke']);
  await a.send('Page.reload',{});
  await sleep(600);
  await until(()=>a.ev('window.__doska?.items.size===6'),'saved paste survives reload');
  console.log('PASS gestures, scale hold and undo, transparent preview, editable cross-board paste, phone, fallback');
  await a.send('Page.navigate',{url:new URL('../dist/doska.html?nopeer',import.meta.url).href});
  await until(()=>a.ev('!!document.querySelector(".flight-actions")'),'offline home');
  assert.ok(await a.ev("getComputedStyle(document.querySelector('.flight-art')).backgroundImage.startsWith('url(\"data:image/png')"));
  await tap('.flight-actions button'); await sleep(350); await tap('.name-next');
  await until(()=>a.ev('!!window.__doska && !!document.querySelector(".page.on")'),'offline create');
  await a.ev(`{
    window.d=__doska;window.reads=0;
    const read=async()=>{reads++;return [new ClipboardItem({'text/plain':new Blob([window.clip],{type:'text/plain'})})]};
    Object.defineProperty(navigator,'clipboard',{value:{read,readText:read}});
    const [x,y]=d.toWorld(450,340);
    d.act(()=>d.addItem({id:'local',page:d.S.page,x,y,w:80,h:60,s:1,z:1,size:3,type:'rect',color:'#3366ff'}));
    d.setTool('select',{noToggle:true});d.S.sel=new Set(['local']);
    const dt=new DataTransfer();
    window.dispatchEvent(new ClipboardEvent('copy',{clipboardData:dt,cancelable:true}));
    window.clip=dt.getData('text/plain');
  }`);
  await sleep(180);
  await paste(300,480);await paste(735,530);
  assert.equal(await a.ev('d.items.size'),3);
  assert.deepEqual(await last(),['rect',735,530]);
  await a.ev("window.clip='Новое'");
  await paste(650,300);
  assert.equal(await a.ev('reads'),3);
  assert.deepEqual(await last(),['text',650,300]);
  console.log('PASS offline file, fresh system clipboard on every paste');
  await checkFill(a);
}

async function checkGuestHome(a) {
  const rootURL = new URL('/',url).href;
  const home = async path => {
    await a.send('Page.navigate',{url:'about:blank'});
    await until(()=>a.ev('location.href==="about:blank"'),'blank');
    await a.send('Page.navigate',{url:rootURL+path});
    await until(()=>a.ev('!!document.querySelector(".flight-actions")'),'guest home '+path);
    await sleep(350);
    assert.ok(await a.ev(`[...document.querySelectorAll('.flight-actions button')].every(b=>b.offsetWidth>0) &&
      !document.querySelector('.am-back,dialog[open],input[type=password],.am-login')`),path);
  };
  await home('');
  assert.ok(await a.ev(`(()=>{
    const art=document.querySelector('svg.flight-tools[aria-hidden=true]');
    return art && getComputedStyle(art).pointerEvents==='none' &&
      !art.querySelector('button,[tabindex],[aria-pressed],a');
  })()`),'home artwork has no interactive tools');
  await a.ev('document.querySelector(".acc-login").click()');
  assert.ok(await a.ev("!!document.querySelector('.am-login input[type=email]')"));
  await a.ev('window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}))');
  assert.ok(await a.ev("!document.querySelector('.am-login')"));
  await home('?sub=1');
  await a.ev("document.querySelector('.acc-login').click()");
  assert.ok(await a.ev("!!document.querySelector('.am-login input[type=email]')"));
  await a.send('Page.reload',{});
  await until(()=>a.ev("!!document.querySelector('.flight-actions') && !document.querySelector('.am-login')"),'reload returns to home');
  await home('#home');
  await a.send('Page.navigate',{url:rootURL+'?sub=1&nopeer#r='+room});
  await until(()=>a.ev('!!window.__doska && !!document.querySelector(".page.on")'),'invite takes priority');
  await sleep(350);
  assert.ok(await a.ev('!document.querySelector(".am-back") && location.hash==="#r='+room+'"'));
  await home('');
  assert.ok(await a.ev("JSON.parse(localStorage.getItem('doska:recent')).length>0"));
  console.log('PASS guest start, optional login, history restore, invite, recent boards');
}

async function checkFillZoom(a) {
  // A single self-intersecting pen stroke. The tails must stay outside the loop.
  await a.ev(`{
    window.focusInk=(z,x=0,y=0)=>{
      Object.assign(d.S.view,{z,x:500-x*z,y:360-y*z});
      d.setTool('bucket',{noToggle:true});
    };
    window.loopAt=(k,size=2,cut=false)=>{
      d.act(()=>{
        d.doc.getMap('items').clear();
        const pts=[[-90,-13],[-63,15],[-40,31],[-12,41],[16,47],[42,50],[55,49],[67,25],
          [73,-10],[67,-29],[43,-36],[5,-46],[-30,-47],[-38,-46],[-47,-24],[-58,2],[-61,24]];
        d.addItem({id:'penLoop',page:d.S.page,x:0,y:0,s:k,z:1,size,type:'stroke',kind:'pen',thin:0,
          ...(cut?{cuts:[{p:[-87,-10],r:3}]}:{}),v:2,color:'#1e1e1e',pts:pts.flatMap(([x,y])=>[10*x,10*y,50])});
      });
    };
    window.seams=span=>{
      const c=document.querySelector('#cv-main'), w=c.width, h=c.height;
      const rgb=c.getContext('2d').getImageData(0,0,w,h).data;
      let gaps=0, edges=0;
      // From the outside, once the outline is opaque, no paper should
      // show through before the solid interior. Sample the curved top edge.
      for(let x=Math.round(w/2-span);x<w/2+span;x++) {
        let line=false;
        for(let y=0;y<h/2+span*.94;y++) {
          const i=4*(y*w+x);
          if(!line && rgb[i+3]>245 && rgb[i+1]<55) {line=true; edges++;}
          if(line && (rgb[i+3]<242 || rgb[i+1]>75)) gaps++;
        }
      }
      return {edges,gaps};
    };
  }`);
  const click=async()=>{
    await a.mouse('mousePressed',500,360);await a.mouse('mouseReleased',500,360,0);
    await sleep(100);
  };
  let original;
  for (const [k,start,end,cut=false] of [[1,1,12],[1,.02,12],[1,12,12],[.1,12,12],[12,1,1],[50,.02,.24],[600,12,.02],[1,1,12,true]]) {
    await a.ev(`loopAt(${k},2,${cut});focusInk(${start})`);
    await click();
    const region=await a.ev("d.pageItems().find(i=>i.type==='region')?.rings");
    assert.ok(region,'fill failed at '+JSON.stringify({k,start}));
    const before=await a.ev(`focusInk(${end},0,-39*${k});d.STATS.full`);
    await until(()=>a.ev('d.STATS.full>'+before),'zoom frame painted');
    const {edges,gaps}=await a.ev('seams('+Math.round(230*k*end/12)+')');
    if (k===1 && !cut) {
      original ??= region;
      assert.deepEqual(region,original,'zoom must not change the stored contour');
    }

    assert.ok(edges>30*k*end && gaps===0,'seams at '+JSON.stringify({k,start,end,edges,gaps}));
  }
  // Three vertical sections, one divided by crossing strokes, one by
  // touching round caps. Inspect the unfilled neighbours and the outline.
  await a.ev(`{
    d.act(()=>{
      d.doc.getMap('items').clear();
      let z=0;
      const line=(x,y,u,v)=>d.addItem({id:'side'+(++z),page:d.S.page,x,y,s:1,z,size:2,
        type:'stroke',kind:'pen',v:2,thin:0,color:'#1e1e1e',pts:[0,0,50,10*(u-x),10*(v-y),50]});
      line(-30,-18,30,-18);line(-30,18,30,18);line(-25,-20,-25,20);line(25,-20,25,20);
      line(-10,-20,-10,20);line(10,-17,10,17);
    });
    focusInk(12);
    window.sample=(x,y)=>Array.from(document.querySelector('#cv-main').getContext('2d').getImageData(x,y,1,1).data).slice(0,3);
  }`);
  await click();
  await a.send('Input.dispatchKeyEvent',{type:'keyDown',key:'3',code:'Digit3'});
  await a.send('Input.dispatchKeyEvent',{type:'keyUp',key:'3',code:'Digit3'});
  await sleep(100);
  assert.deepEqual(await a.ev('sample(500,360)'),[224,49,49]);
  for (const x of [300,700]) assert.notDeepEqual(await a.ev('sample('+x+',360)'),[224,49,49]);
  for (const x of [380,620]) assert.deepEqual(await a.ev('sample('+x+',360)'),[30,30,30]);
  // Old saved patches have integer contours at the last empty pixel.
  await a.ev(`{
    d.act(()=>{
      d.doc.getMap('items').clear();
      d.addItem({id:'oldBox',page:d.S.page,type:'rect',x:-20,y:-18,w:40,h:36,s:1,z:2,size:2,color:'#1e1e1e'});
      d.addItem({id:'old',page:d.S.page,type:'region',x:-18.5,y:-16.5,s:.5,z:1,
        w:74,h:66,rings:[[0,0,74,0,74,66,0,66]],color:'#1e1e1e'});
    });
  }`);await sleep(100);
  assert.equal(await a.ev('seams(200).gaps'),0);
  console.log('PASS fill edges: 2–1200%, tiny and oversized loops, cuts, touching strokes, legacy fills');
}

async function checkFill(a) {
  await a.send('Emulation.setDeviceMetricsOverride',{width:1380,height:840,deviceScaleFactor:1,mobile:false});
  await a.ev(`{
    d.act(()=>{
      const put=(id,type,x,y,extra={})=>{
        const [u,v]=d.toWorld(x,y);
        d.addItem({id,type,x:u,y:v,page:d.S.page,w:130,h:110,s:1,z:30,size:4,color:'#121212',...extra});
      };
      put('box','rect',220,140);
      put('tri','poly',410,140,{closed:true,pts:[[0,100],[120,100],[60,0]]});
      put('solid','fig',620,130,{kind:'cube',w:150,h:150});
      put('frame','rect',850,150);
      put('cross','line',915,140,{x1:0,y1:0,x2:0,y2:130});
      put('loop','stroke',900,400,{kind:'pen',v:2,size:8,pts:Array.from({length:66},(_,i)=>
        [Math.round(500+500*Math.cos(i*Math.PI/32)),Math.round(500+500*Math.sin(i*Math.PI/32)),50]).flat()});
      put('open','stroke',1100,400,{kind:'pen',v:2,size:8,pts:[0,0,50,1000,0,50,1000,1000,50,0,1000,50]});
      put('pic','image',1120,150,{src:document.createElement('canvas').toDataURL()});
      put('lock','ellipse',1100,570,{locked:true});
      put('wide','ellipse',870,580,{w:160,h:130});
      put('inner','ellipse',925,620,{w:50,h:50});
    });
    window.pixel=(x,y)=>Array.from(document.querySelector('#cv-main').getContext('2d').getImageData(x,y,1,1).data).slice(0,3);
  }`);
  await sleep(220);
  const click=async(x,y)=>{await a.mouse('mousePressed',x,y);await a.mouse('mouseReleased',x,y,0);await sleep(100);};
  const center=async sel=>{
    const xy=await a.ev(`(()=>{const e=[...document.querySelectorAll('${sel}')].find(n=>n.offsetWidth);if(!e)return;const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    assert.ok(xy,sel);return xy;
  };
  const btn=async sel=>click(...await center(sel));
  const bucket='.toolbar [aria-label="Заливка"]';
  const checkShading=async expected=>{
    assert.deepEqual(await a.ev(`(()=>{const b=document.querySelector('.bucket-shadow');
      return b && [b.getAttribute('aria-checked'),getComputedStyle(b.querySelector('.bucket-check svg')).visibility]})()`),
      [String(expected),expected?'visible':'hidden'],'shading menu and checkmark');
  };
  const leaveMenu=async()=>{
    await a.mouse('mouseMoved',1040,360,0);
    await until(()=>a.ev("!document.querySelector('.bucket-shadow')"),'close on mouse leave');
  };
  // Open by hover from another tool. Clicking the tick must not dismiss the menu.
  await a.mouse('mouseMoved',...await center(bucket),0);
  await until(()=>a.ev("!!document.querySelector('.bucket-shadow')"),'open on hover');
  await checkShading(false);
  await a.mouse('mouseMoved',...await center('.bucket-check'),0);
  await btn('.bucket-check');await checkShading(true);
  await a.mouse('mouseMoved',...await center('.bucket-shadow .mi-l'),0);
  await sleep(420);await checkShading(true);
  await btn('.bucket-shadow .mi-l');await checkShading(false);
  await leaveMenu();
  const color=async n=>{
    if(!await a.ev("!!document.querySelector('.toolbar .colors .cbtn')?.offsetWidth")) await btn('.cur-color');
    await btn('.cbtn[style*="'+n+'"]');
  };
  const regions=()=>a.ev("d.pageItems().filter(i=>i.type==='region').length");
  await btn(bucket);assert.equal(await a.ev('d.S.tool'),'bucket');
  await color('#e03131');await click(280,200);
  assert.deepEqual(await a.ev("pixel(280,200)"),[224,49,49]);
  await color('#1971c2');
  assert.equal(await a.ev("d.items.get('box').fillColor"),'#1971c2');
  assert.equal(await a.ev("d.items.get('box').color"),'#121212');
  await click(470,211);assert.deepEqual(await a.ev('pixel(470,211)'),[25,113,194]);
  await click(705,201);assert.equal(await a.ev("d.items.get('solid').faceShading"),false);
  await btn(bucket);await btn('[data-grp="size:bucket"] [role=checkbox]');
  await checkShading(true);
  assert.ok(await a.ev("d.items.get('solid').faceShading && d.items.get('solid')._sv.shadows.length>=2"));
  await btn('.bucket-check');await checkShading(false);
  assert.equal(await a.ev("d.items.get('solid').faceShading"),false);
  await btn('.bucket-check');await checkShading(true);
  assert.equal(await a.ev("d.items.get('solid').faceShading"),true);
  await leaveMenu();
  await click(880,211);
  assert.equal(await regions(),1);
  assert.deepEqual(await a.ev('pixel(880,211)'),[25,113,194]);
  assert.notDeepEqual(await a.ev('pixel(945,211)'),[25,113,194]);
  await color('#2f9e44');await click(880,211);
  assert.equal(await regions(),1,'reuse the same compartment');
  await click(950,450);assert.equal(await regions(),2);
  await color('#2f9e44');assert.deepEqual(await a.ev('pixel(950,450)'),[47,158,68]);
  await click(1150,450);await click(1160,210);await click(1150,620);
  await color('#e03131');assert.deepEqual(await a.ev('pixel(950,450)'),[47,158,68]);
  assert.ok(await a.ev("!d.items.get('pic').fill && !d.items.get('lock').fill"));
  assert.equal(await regions(),2);
  await click(900,645);assert.equal(await regions(),3);
  assert.deepEqual(await a.ev('pixel(900,645)'),[224,49,49]);
  assert.notDeepEqual(await a.ev('pixel(950,645)'),[224,49,49]);
  await a.ev('d.undo.undo();void 0');assert.equal(await regions(),2);
  await a.ev('d.undo.redo();void 0');assert.equal(await regions(),3);
  await btn(bucket);await btn('.bucket-modes button:last-child');
  assert.ok(await a.ev("document.querySelector('.bucket-modes button:last-child').ariaPressed==='true'"));
  await leaveMenu();
  await click(950,450);assert.equal(await regions(),2);
  assert.ok(await a.ev("d.items.has('loop')"));
  await a.ev('d.undo.undo();void 0');assert.equal(await regions(),3);
  await a.ev('d.undo.redo();void 0');assert.equal(await regions(),2);
  await click(880,211);assert.equal(await regions(),1);
  assert.ok(await a.ev("d.items.has('cross') && d.items.has('frame')"));
  await click(280,200);await click(705,201);
  assert.ok(await a.ev("!d.items.get('box').fill && d.items.get('box').color==='#121212' && !d.items.get('solid').fill && !d.items.get('solid').faceShading"));
  await click(1150,210);await click(1150,620);await click(280,200);
  assert.ok(await a.ev("d.items.has('pic') && d.items.has('lock') && !d.items.get('box').fill"));
  await color('#1971c2');await click(280,200);
  assert.equal(await a.ev("d.items.get('box').fillColor"),'#1971c2');
  console.log('PASS fill: palette, polygon, solid shadows, split area, pen, gaps, image, lock, hole, undo/redo');
}

