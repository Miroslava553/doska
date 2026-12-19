// Run after "node build.mjs" in source/. Real HTTP + SQLite + two fresh
// browser profiles. No outbound mail, remote accounts or production storage.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = await fs.mkdtemp(path.join(os.tmpdir(),'lodl-library-test-'));
const staticDir = fileURLToPath(new URL('../../source/dist/lodl/',import.meta.url));
await fs.access(path.join(staticDir,'index.html'));
Object.assign(process.env,{DATA_DIR:root,STATIC_DIR:staticDir,SITE_URL:'http://127.0.0.1',
  SMTP_HOST:'smtp.test',SMTP_USER:'noreply@example.test',SHOP_ID:'',SECRET_KEY:''});
let subject;
require('nodemailer').createTransport = () => ({sendMail:async m=>{
  subject=m.subject;
  return {accepted:[m.to], rejected:[]};
}});
const {server,db,shutdown} = require('../index.js');
server.listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port+'/';
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const errors=[], children=[], sockets=[];
async function until(fn,label) {
  for(let i=0;i<150;i++){ if(await fn())return; await sleep(60); }
  throw Error('Timeout: '+label+' '+errors.join('; '));
}
async function browser(label) {
  const dir=path.join(root,label);
  const exe=process.env.CHROME_PATH || (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'chromium');
  const proc=spawn(exe,['--headless=new','--remote-debugging-port=0','--no-first-run','--disable-extensions',
    '--disable-background-networking','--disable-background-timer-throttling','--disable-renderer-backgrounding',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+dir,'about:blank'],
    {stdio:'ignore',windowsHide:true});
  children.push(proc);
  let port;
  await until(async()=>{try{port=(await fs.readFile(path.join(dir,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();return !!port;}catch{return false;}},label+' Chrome');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  sockets.push(ws);await once(ws,'open');
  let seq=0;
  const pending=new Map();
  ws.onmessage=({data})=>{
    const m=JSON.parse(data);
    if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
    if(!m.id)return;
    const p=pending.get(m.id);pending.delete(m.id);
    if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);
  };
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));
  });
  const ev=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  await send('Runtime.enable');await send('Network.enable');
  await send('Page.navigate',{url});
  const wait=expr=>until(()=>ev(expr),label+' '+expr);
  const click=async selector=>{
    const sel=JSON.stringify(selector);
    await wait('!!document.querySelector('+sel+')?.offsetWidth');
    await ev('document.querySelector('+sel+').click()');
  };
  const input=async (sel,value)=>{
    await wait('!!document.querySelector('+JSON.stringify(sel)+')');
    await ev('(()=>{const input=document.querySelector('+JSON.stringify(sel)+');input.value='+JSON.stringify(value)+';input.dispatchEvent(new Event("input",{bubbles:true}))})()');
  };
  const offline=value=>send('Network.emulateNetworkConditions',{offline:value,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await wait("!!document.querySelector('.acc-login')");
  const resize=(width,height)=>send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const capture=async name=>{
    if(!process.env.LODL_SHOTS)return;
    await sleep(350);
    const shot=await send('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(process.env.LODL_SHOTS,name+'.png'),Buffer.from(shot.data,'base64'));
  };
  if(label==='A'){
    await wait("!!document.querySelector('.flight-tools')");
    assert.ok(await ev("!document.querySelector('.am-test') && !document.body.innerText.includes('Про · демо')"));
    assert.ok(await ev("fetch('/flight-v1.png').then(r=>r.ok && r.headers.get('content-type')==='image/png')"));
    for(const [w,h] of [[320,568],[390,844],[844,390],[768,1024],[1440,810]]){
      await resize(w,h); await sleep(120);
      await capture('home-'+w);
      assert.ok(await ev("document.querySelector('#start').scrollWidth<=innerWidth && [...document.querySelectorAll('.home-top button,.flight-actions button,.flight-tools button')].every(b=>{const r=b.getBoundingClientRect();return r.width && r.right<=innerWidth+1 && r.left>=-1})"),'width '+w);
    }
    await click('.acc-login');await wait("!!document.querySelector('#doska-email')");await click('.am-x');
    await click('.flight-actions button:last-child');await click('.flight-submit');
    await wait("!!document.querySelector('.flight-modal .err').textContent");await click('.flight-close');
    await click('.flight-actions button');await click('.name-cancel');
    assert.ok(await ev(`(()=>{
      const art=document.querySelector('svg.flight-tools[aria-hidden=true]');
      return art && getComputedStyle(art).pointerEvents==='none' &&
        !art.querySelector('button,[tabindex],[aria-pressed],a');
    })()`),'home artwork is decorative');
    await click('.flight-footer button');await click('.fb-x');
    console.log('PASS guest, responsive home, login, invalid join, cancel, toolbar, feedback');
  }
  await click('.my-boards');
  if(label==='A'){
    await click('.bf-add');await wait("!!document.querySelector('.am-back') && !document.querySelector('.small-dialog')");
    await click('.am-back .am-x');
    await click('.my-boards');await wait("location.hash!=='#boards'");await click('.my-boards');
  }
  await wait("location.hash==='#boards' && !!document.querySelector('.library')?.offsetWidth");
  if(label==='Guest'){
    await send('Page.navigate',{url:url+'?nopeer#r=abcd-xyza-jkmn'});
    await wait("!!document.querySelector('#cv-main') && !document.querySelector('#start')");
    await send('Page.navigate',{url:url+'#boards'});
    await wait("!!document.querySelector('.library')?.offsetWidth");
    await click('.my-boards');await wait("!!document.querySelector('.flight-actions')?.offsetWidth");
    await click('.flight-actions button:last-child');await input('.flight-modal input','abcd-xyza-jkmn');
    await click('.flight-submit');await wait("!!document.querySelector('#cv-main') && location.hash==='#r=abcd-xyza-jkmn'");
    console.log('PASS guest link and join by code directly open editor');
    return;
  }
  const login=async body=>ev("fetch('/api/login/"+(body.code?'verify':'start')+"',{method:'POST',headers:{'X-Lodl':'1','Content-Type':'application/json'},body:JSON.stringify("+JSON.stringify(body)+")}).then(r=>r.status)");
  const email='library@example.test';
  assert.equal(await login({email}),200);
  assert.equal(await login({email,code:subject.match(/\d{6}/)[0]}),200);
  const refresh=async()=>{
    await ev("window.beforeReload=true;location.reload()");
    await sleep(200);
    await wait("!window.beforeReload && !!document.querySelector('.acc-btn')");
  };
  return {ev,click,input,wait,refresh,offline,resize,capture,send};
}

try {
  await browser('Guest');
  const a=await browser('A'), b=await browser('B');
  const user=db.prepare('SELECT id FROM users').get().id;
  db.prepare("INSERT INTO subs(user,period,until,started) VALUES(?,'month',?,?)").run(user,Date.now()+86400000,Date.now());
  const room='abcd-efgh-jkmn';
  const put=db.prepare('INSERT INTO kv(user,coll,id,data,size,t) VALUES(?,?,?,?,0,1)');
  put.run(user,'boards',room,JSON.stringify({title:'Урок',folder:'alg',t:1}));
  put.run(user,'bfolders','alg',JSON.stringify({name:'Алгебра',t:1}));
  const ready=p=>p.wait("document.querySelector('.bfold')?.textContent==='Алгебра'");
  await Promise.all([a.refresh(),b.refresh()]);
  await Promise.all([ready(a),ready(b)]);
  const folderMenu=async p=>p.ev("document.querySelector('.bf-chip:last-child').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
  const rename=async(p,name)=>{
    await folderMenu(p);await p.click('.bf-menu .mi');await p.input('.small-dialog input',name);await p.click('.small-dialog .primary');
  };
  const sent=p=>p.wait("JSON.parse(localStorage['doska:library:library@example.test']).edits.length===0");
  for (const [w,h] of [[320,640],[390,844],[1440,810]]) {
    await a.resize(w,h);await sleep(100);await a.capture('shelf-'+w);
    assert.ok(await a.ev("document.querySelector('.library').scrollWidth<=innerWidth+1"),'library width '+w);
  }
  await a.input('.find-board input','ABCDEFGHJKMN');
  await a.wait("!!document.querySelector('.brow')");
  await a.input('.find-board input','другое');
  await a.wait("!document.querySelector('.brow')");
  await a.input('.find-board input','');
  await a.click('.bf-add');await a.input('.small-dialog input',' алгебра ');
  await a.wait("document.querySelector('.small-dialog .primary').disabled && !!document.querySelector('.folder-warning').textContent");
  await a.click('.small-dialog .btn:not(.primary)');
  console.log('PASS responsive library, code search, duplicate folder');
  await b.offline(true);
  await rename(b,'Старое имя');
  await b.wait("document.querySelector('[role=status]:not([hidden])')?.textContent.includes('синхронизирован')");
  await rename(a,'Математика');await sent(a);
  await b.offline(false);
  await b.wait("document.querySelector('.bfold')?.textContent==='Математика'");
  console.log('PASS offline competing rename, reconnect');
  await a.click('.bf-add');await a.input('.small-dialog input','Физика');await a.click('.small-dialog .primary');await sent(a);
  await a.click('.bf-chip');await a.click('.bmove');await a.click('.bf-menu .mi:nth-child(3)');await sent(a);
  await b.refresh();await b.wait("document.querySelector('.bfold')?.textContent==='Физика'");
  await b.click('.bmove');await b.click('.bf-menu .mi:nth-last-child(2)');await sent(b);
  await a.refresh();await a.wait("document.querySelector('.brow') && !document.querySelector('.bfold')");
  console.log('PASS create, move, remove from folder, reload');
  await a.click('.bmove');await a.click('.bf-menu .mi:nth-child(3)');await sent(a);
  await b.refresh();await b.wait("document.querySelector('.bfold')?.textContent==='Физика'");
  await b.offline(true);
  await rename(b,'Старый кэш');
  await folderMenu(a);await a.click('.bf-menu .danger');await a.click('.small-dialog .btn.danger');await sent(a);
  await b.offline(false);
  await b.wait("document.querySelectorAll('.bf-chip').length===2 && !document.querySelector('.bfold')");
  await Promise.all([a.refresh(),b.refresh()]);
  for(const p of [a,b])await p.wait("document.querySelector('.bname')?.textContent==='Урок' && !document.querySelector('.bfold') && document.querySelectorAll('.bf-chip').length===2");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kv WHERE coll='bfolders'").get().n,1);
  assert.equal(JSON.parse(db.prepare("SELECT data FROM kv WHERE coll='boards'").get().data).folder,'');
  assert.deepEqual(errors,[]);
  console.log('PASS delete with stale device, both profiles reopened, lesson intact');
  await b.offline(true);
  await b.click('.bmove');await b.click('.bf-menu .mi:last-child');
  await b.input('.small-dialog input','Новая тема');await b.click('.small-dialog .primary');
  await b.wait("document.querySelector('.bf-chip.on')?.textContent==='Новая тема' && !!document.querySelector('.brow')");
  await b.offline(false);await sent(b);
  await a.refresh();await a.wait("document.querySelector('.bfold')?.textContent==='Новая тема'");
  await a.click('.bdel');
  await a.click('.my-boards');await a.wait("!!document.querySelector('.flight-actions')?.offsetWidth");
  await a.click('.flight-actions button:last-child');
  await a.wait("!!document.querySelector('dialog[open] .undo-btn')?.offsetWidth");
  await a.click('.undo-btn');await a.click('.flight-close');await a.click('.my-boards');
  await a.wait("document.querySelector('.bfold')?.textContent==='Новая тема'");
  assert.deepEqual(errors,[]);
  console.log('PASS move to new folder offline, remote assignment and undo');
  await a.click('.bf-chip:last-child');await a.click('.new-board');
  await a.input('.name-line input','Урок 42');await a.click('.name-next');
  await a.wait("!!document.querySelector('#cv-main') && location.hash.startsWith('#r=')");
  await sent(a);
  await b.refresh();
  await b.wait("[...document.querySelectorAll('.bname')].some(b=>b.textContent==='Урок 42')");
  await a.wait("document.querySelector('.btitle')?.textContent==='Урок 42'");
  await a.click('.btitle');await a.input('.title-inp','Урок 43');
  await a.ev("document.querySelector('.title-inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
  await until(()=>db.prepare("SELECT data FROM kv WHERE coll='boards'").all().some(r=>JSON.parse(r.data).title==='Урок 43'),'renamed on server');
  await b.refresh();
  await b.wait("[...document.querySelectorAll('.bname')].some(b=>b.textContent==='Урок 43')");
  await a.click('[aria-label="К списку досок"]');await a.wait("location.hash==='#boards' && !!document.querySelector('.library')?.offsetWidth");
  console.log('PASS rename on second device, return to library');
  await b.click('.my-boards');await b.wait("!!document.querySelector('.flight-actions')?.offsetWidth");
  await b.click('.flight-actions button');await b.click('.name-next');
  await b.wait("!!document.querySelector('#cv-main') && !JSON.parse(localStorage['doska:recent'])[0].title");
  await a.send('Page.navigate',{url:url+'?nopeer#r=abcd-efgh-jkmn'});
  await a.wait("!!document.querySelector('#cv-main') && JSON.parse(localStorage['doska:recent'])[0].room==='abcd-efgh-jkmn'");
  assert.deepEqual(errors,[]);
  console.log('PASS named lesson in folder, untitled lesson, direct lesson link');
} finally {
  for(const ws of sockets)ws.close();
  for(const child of children)child.kill();
  await shutdown();
  if(path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('lodl-library-test-'))
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
