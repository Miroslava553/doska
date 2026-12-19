// Two real guest/account clients. Temporary SQLite only. No external traffic.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { browser, db, errors, room, shutdown, sleep, until, url } from './network-harness.mjs';
try {
  const pair=await Promise.all([browser(),browser()]);
  const both=code=>Promise.all(pair.map(p=>p.ev(code)));
  const now=Date.now(), token=randomBytes(24).toString('hex');
  db.prepare("INSERT INTO users (id,email,created) VALUES (1,'test@example.test',?)").run(now);
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run(createHash('sha256').update(token).digest('hex'),1,now,now);
  const login=async p=>{
    await p.send('Network.setCookie',{url,name:'lodl_s',value:token,httpOnly:true});
    await p.send('Page.reload',{});
    await until(()=>p.ev('!!window.__doska && !window.d && !!document.querySelector(".page.on")'),'test user');
    await p.ev("void(window.d=__doska)");
  };
  await login(pair[0]);
  const saved=()=>db.prepare('SELECT size,t FROM boards WHERE room=?').get(room);
  const count=async n=>(await both('d.items.size')).every(k=>k===n);
  await both("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"')");
  await until(async()=> (await both('!!document.querySelector(".status.green")')).every(Boolean),'connected');
  await until(saved,'first cloud save');
  await both("window.warnings=0; d.hub.on('status',s=>{if(s.delayed || !s.peers.length)warnings++})");
  let total=0;
  async function write(label) {
    const times=[], start=saved().t;
    for(let i=0;i<12;i++){
      const rows=[210+12*i,405+12*i], t=Date.now();
      await Promise.all(pair.map(async (p,n)=>{
        const y=rows[n];
        await p.pen('mousePressed',230,y);
        await p.pen('mouseMoved',330,y);
        await until(()=>pair[1-n].pixel(270,y),'live overlay');
        times.push(Date.now()-t);
      }));
      await Promise.all(pair.map((p,n)=>p.pen('mouseReleased',330,rows[n])));
      total+=2;
      await until(()=>count(total),'received at both ends');
      await sleep(600);
    }
    assert.ok(saved().t>start,'save during input');
    times.sort((a,b)=>a-b);
    console.log({label,bytes:saved().size,firstPixelMs:{p95:times[22],max:times[23]},warnings:await both('warnings')});
    assert.ok(times[23]<1000);
  }
  await write('empty');
  await pair[0].ev(`d.act(()=>{for(let i=0;i<5000;i++){
    const [x,y]=d.toWorld(120+i%70*11,105+Math.floor(i/70)*5);
    d.addItem({id:'s'+i,page:d.S.page,x,y,s:1,z:100+i,type:'rect',size:1,w:6,h:3,color:'#444'});
  }})`);
  total+=5000;
  await until(()=>count(total),'5000 objects',30000);
  await until(()=>saved().size>500000,'large state saved',20000);
  await write('5000 objects');
  const signature="d.pageItems().filter(i=>i.type==='stroke').map(i=>[i.id,i.pts,i.x,i.y,i.z])";
  await pair[1].ev("d.undo.undo();void 0");
  await until(()=>count(total-1),'undo last guest stroke');
  const [a,b]=await both(signature);
  assert.deepEqual(a,b);assert.equal(a.length,47);
  const prev=saved().t;
  await until(()=>saved().t>prev,'guest undo persisted',18000);
  // A brand new profile with no direct connection or local history must load
  // the same document, including the other guest's changes.
  const fresh=await browser();
  await login(fresh);
  await until(()=>fresh.ev('d.items.size==='+(total-1)),'cloud-only restore',20000);
  assert.deepEqual(await fresh.ev(signature),a);
  assert.deepEqual(errors,[]);
  console.log('PASS account and guest, live ink, saves and guest undo in a fresh browser');
} finally { await shutdown(); }
