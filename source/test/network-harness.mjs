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
const {server,db,shutdown:closeServer} = createRequire(import.meta.url)('../../server/index.js');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const room = 'abcd-efgh-jkmn';
const url = 'http://127.0.0.1:' + server.address().port + '/?nopeer#r=' + room;
async function until(fn, label, timeout = 10000) {
  const started = Date.now();
  do { if (await fn()) return Date.now() - started; await sleep(20); } while (Date.now() - started < timeout);
  throw Error('Timed out: ' + label + ' ' + errors.join('; '));
}
async function browser({liveRelay=false}={}) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lodl-ink-'));
  profiles.push(profile);
  const executable = process.env.CHROME_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'chromium');
  const hosts='--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'+(liveRelay?', EXCLUDE lodl.ru':'');
  const proc = spawn(executable, ['--headless=new','--remote-debugging-port=0','--no-first-run','--allow-loopback-in-peer-connection','--disable-features=WebRtcHideLocalIpsWithMdns','--disable-background-networking','--disable-extensions','--disable-renderer-backgrounding','--disable-background-timer-throttling',hosts,'--user-data-dir='+profile,'about:blank'], {windowsHide:true,stdio:'ignore'});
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
    const p=pending.get(m.id); if (!p) return;
    pending.delete(m.id);
    if(m.error) p.reject(Error(m.error.message)); else p.resolve(m.result);
  };
  ws.onclose=()=>{ for(const p of pending.values()) p.reject(Error('Chrome disconnected'));pending.clear(); };
  const send = (method,params={}) => new Promise((resolve,reject) => {
    if(ws.readyState!==1) return reject(Error('Chrome closed'));
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Stalled Chrome: '+method))},30000);
    pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
    ws.send(JSON.stringify({id,method,params}));
  });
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
export { browser, until, sleep, errors, room, url, profiles, db, server };
export async function shutdown() {
  for(const ws of sockets)ws.close();
  for(const p of children)p.kill();
  await closeServer();
  profiles.push(root);
  for(const d of profiles) await fs.rm(d,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}
