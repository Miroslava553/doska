'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const Y = require('yjs');
const WS = require('ws');
const { setTimeout: sleep } = require('node:timers/promises');

async function exercise(){
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE boards (room TEXT PRIMARY KEY, state BLOB, size INTEGER, t INTEGER)');
  const fail=(status,msg)=>Object.assign(new Error(msg),{status});
  const store=require('../board-merge.js')(db,40*1024*1024,fail,console.log);
  const server=http.createServer(), relay=require('../relay.js').attach(server);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='ws://127.0.0.1:'+server.address().port+'/api/relay?room='+'b'.repeat(32);
  const a=new WS(url), b=new WS(url);
  let probe;
  try {
    const [[first],[second]]=await Promise.all([once(a,'message'),once(b,'message')]);
    assert.notEqual(JSON.parse(first).id,JSON.parse(second).id);
    const packet=Buffer.alloc(10);
    packet.writeUInt32BE(JSON.parse(second).id);
    const doc=new Y.Doc(), map=doc.getMap('items');
    doc.transact(()=>{
      for(let i=0;i<10000;i++){
        const m=new Y.Map();
        const data={id:'test'+i,page:'p1',type:'stroke',x:i,y:80,s:1,z:i+1,size:2,color:'#171717',pts:Array.from({length:60},(_,j)=>j*.1)};
        for(const [k,v] of Object.entries(data))m.set(k,v);
        map.set(data.id,m);
      }
    });
    const buf=Y.encodeStateAsUpdate(doc);
    const update=i=>{const d=new Y.Doc();d.getMap('items').set('user'+i,i);return Y.encodeStateAsUpdate(d)};
    const load=()=>db.prepare("SELECT state FROM boards WHERE room='test'").get().state;
    await store('test',buf);
    // Measure gaps at the recipient, including pauses before dispatch.
    let last=performance.now(),gaps=[];
    b.on('message',(_,binary)=>{if(binary){const t=performance.now();gaps.push(t-last);last=t}});
    probe=setInterval(()=>a.send(packet),15);
    await sleep(60);
    const old=Y.mergeUpdates([buf,update(0)]);
    const baseline=new Y.Doc();Y.applyUpdate(baseline,old);baseline.destroy();
    await sleep(60);
    const before=Math.max(...gaps);gaps=[];
    const saving=Promise.all([store('test',update(1)),store('test',update(2))]);
    assert.equal(store.wait('other'),undefined);
    await store.wait('test');
    const snapshot=load();
    await saving;
    await sleep(60);
    const after=Math.max(...gaps);
    console.log({beforeMaxGap:Math.round(before),afterMaxGap:Math.round(after),forwarded:gaps.length,bytes:buf.length});
    assert.ok(gaps.length>10 && after<before,'relay should continue during saves');
    clearInterval(probe);
    const reopened=new Y.Doc();
    Y.applyUpdate(reopened,snapshot);
    assert.equal(reopened.getMap('items').size,10002,'reload observes both pending writes');
    reopened.destroy();
    const valid=load();
    await assert.rejects(store('test',Uint8Array.of(9,9,9,9)),{status:400});
    assert.deepEqual(load(),valid);
    await store('test',update(3));
    const out=new Y.Doc(); Y.applyUpdate(out,load());
    assert.equal(out.getMap('items').size,10003);
    console.log('PASS saved both concurrent edits and rejected malformed data');
  } finally {
    clearInterval(probe);
    a.terminate();b.terminate();relay.close();server.close();db.close();
  }
}
exercise().catch(e=>{console.error(e);process.exitCode=1});
