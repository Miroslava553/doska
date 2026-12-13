// node --test server/test/library.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import makeServer from '../library.js';
import { librarySync, selectLibrary } from '../../source/src/library.js';

const email = 'teacher@example.test', room = 'aaaa-bbbb-cccc';
function setup(t,canOrganize=()=>true) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT);
    INSERT INTO users VALUES(1,'teacher@example.test'),(2,'other@example.test');
    CREATE TABLE kv(user INTEGER,coll TEXT,id TEXT,data TEXT,size INTEGER,t INTEGER,PRIMARY KEY(user,coll,id));`);
  const server = makeServer({
    db, canOrganize, rnd:()=>randomUUID(), okId:x => typeof x === 'string' && !!x, okRoom:x => x.length === 14,
    fail:(status,msg) => Object.assign(Error(msg),{status}),
    tx:fn => {
      db.exec('BEGIN IMMEDIATE');
      try { const result = fn(); db.exec('COMMIT'); return result; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  });
  const seed = (coll,id,data) => db.prepare('INSERT INTO kv VALUES(1,?,?,?,0,1)').run(coll,id,JSON.stringify(data));
  seed('bfolders','a',{name:'Алгебра'});
  seed('bfolders','b',{name:'Физика'});
  seed('boards',room,{title:'Задачи',folder:'a',t:1});
  const read = () => server.sync(1,{email});
  function device(store = {}) {
    const LS = {get:(k,d) => structuredClone(store[k] ?? d),set:(k,v) => {store[k]=structuredClone(v);}};
    const d = {store, owner:email, send:body => server.sync(1,body)};
    d.connect = () => Object.assign(d,librarySync(LS,{email:()=>d.owner,request:b=>d.send(b),
      render:()=>{},status:msg=>{d.message=msg;}}));
    return d.connect();
  }
  return {db,server,seed,device,read};
}

test('legacy records, stale clock, explicit move and unassignment, stale old client',async t=>{
  const {device,server,read} = setup(t);
  const a=device(), b=device();
  await a.sync(); await b.sync();
  await a.edit('rename','a',{name:'Геометрия'});
  await a.edit('move',room,{folder:'b'});
  b.store.recent[0].t=9999999999999;
  await b.sync();
  assert.equal(b.store.bfolders.find(f=>f.id==='a').name,'Геометрия');
  assert.equal(b.store.bfolderOf[room],'b');
  await a.edit('move',room,{folder:''});
  server.legacyWrite(1,'boards',room,{folder:'a',title:'old',t:99999999999999});
  await b.sync(); assert.deepEqual(b.store.bfolderOf,{});
  assert.equal(read().boards[0].folder,'');
});

test('offline replay cannot undo a competing move or recreate a deleted folder',async t=>{
  const {device,read,server}=setup(t);
  const a=device(),b=device();
  await a.sync(); await b.sync();
  const send=b.send;
  b.send=()=>{throw Error('offline');};
  await b.edit('rename','a',{name:'Old'});
  await b.edit('move',room,{folder:''});
  assert.match(b.message,/не синхронизирован/);
  await a.edit('move',room,{folder:'b'});
  await a.edit('delete','a');
  b.connect(); b.send=send;
  await b.sync();
  assert.match(b.message,/другом устройстве/);
  assert.equal(b.store.bfolderOf[room],'b');
  assert.deepEqual(b.store.bfolders.map(x=>x.id),['b']);
  assert.throws(()=>server.legacyWrite(1,'bfolders','a',{name:'Old'}),{status:409});
  assert.equal(read().folders.length,1);
});

test('offline create, rename and move survive reload and lost response',async t=>{
  const {device,read}=setup(t); const a=device();
  await a.sync();
  const send=a.send;
  a.send=()=>{throw Error('offline');};
  await a.edit('create','c',{name:'Новая'});
  await a.edit('rename','c',{name:'Седьмой класс'});
  await a.edit('move',room,{folder:'c'});
  a.connect(); a.send=body=>{send(body); throw Error('lost acknowledgement');};
  await a.sync();
  a.send=send; await a.sync();
  const data=read();
  assert.equal(data.folders.filter(f=>f.id==='c').length,1);
  assert.equal(data.folders.find(f=>f.id==='c').name,'Седьмой класс');
  assert.equal(data.boards[0].folder,'c');
  assert.equal(a.store['library:'+email].edits.length,0);
  assert.equal(a.message,'');
});

test('atomic deletion includes non-recent boards and rolls back a failed write',async t=>{
  const {db,seed,device,read}=setup(t);
  for(let i=0;i<220;i++) seed('boards',String(i).padStart(4,'0')+'-eeee-ffff',{folder:'a',title:'Test',t:10});
  const a=device(); await a.sync();
  db.exec(`CREATE TRIGGER broken BEFORE INSERT ON kv WHEN NEW.id='0111-eeee-ffff'
    BEGIN SELECT RAISE(ABORT,'simulated disk error'); END;`);
  await a.edit('delete','a');
  assert.equal(read().folders.length,2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM library_removed').get().n,0);
  db.exec('DROP TRIGGER broken');
  await a.sync();
  assert.equal(read().folders.length,1);
  const rows=db.prepare("SELECT data FROM kv WHERE coll='boards'").all();
  assert.equal(rows.length,221);
  assert.ok(rows.every(r=>JSON.parse(r.data).folder===''));
});

test('edits made during refresh are not overwritten and user changes discard stale responses',async t=>{
  const {device,server,read}=setup(t); const a=device();
  await a.sync(); const send=a.send;
  let release;
  a.send=body=>new Promise(resolve=>{const snapshot=send(body);release=()=>resolve(snapshot);});
  const pending=a.sync();
  a.edit('move',room,{folder:'b'});
  a.send=send; release(); await pending;
  assert.equal(read().boards[0].folder,'b');
  a.send=body=>{a.owner='other@example.test';return send(body);};
  a.store.bfolderOf={};
  await a.sync(); assert.deepEqual(a.store.bfolderOf,{});
  assert.throws(()=>server.sync(2,{email}),{status:409});
  assert.deepEqual(server.sync(2,{email:a.owner}).boards,[]);
});

test('deleted boards stay absent during ordinary sync, deliberate reopen starts unfiled',async t=>{
  const {device,server}=setup(t);
  const a=device(), b=device();
  await a.sync(); await b.sync();
  await a.edit('forget',room); await b.sync();
  assert.deepEqual(b.store.recent,[]);
  server.legacyWrite(1,'boards',room,{title:'Reopened',reopen:true,t:23});
  await b.sync(); assert.equal(b.store.recent[0].room,room);
  assert.deepEqual(b.store.bfolderOf,{});
  const stale=server.sync(1,{email,edits:[{type:'move',id:room,base:'initial',token:'oldMove',folder:'a'}]});
  assert.deepEqual(stale.conflicts,[room]);
  assert.equal(stale.boards[0].folder,'');
});

test('switching accounts preserves guest import and separates library caches',()=>{
  const store={recent:[{room}],bfolders:[{id:'a',name:'A'}],bfolderOf:{[room]:'a'},bfolderCur:'a'};
  const LS={get:(k,d)=>structuredClone(store[k]??d),set:(k,v)=>{store[k]=structuredClone(v);}};
  selectLibrary(LS,email);
  assert.equal(store.recent[0].room,room);
  selectLibrary(LS,'other@example.test');
  assert.deepEqual(store.recent,[]);
  assert.deepEqual(store.bfolders,[]);
  store.bfolders.push({id:'b',name:'B'});
  selectLibrary(LS,email);
  assert.equal(store.bfolderOf[room],'a');
  assert.equal(store.bfolders[0].name,'A');
  assert.equal(store.bfolderCur,'a');
});

test('first sync after upgrade repairs an orphan and never uploads cached folders',async t=>{
  const {seed,device,read}=setup(t);
  const orphan='dddd-eeee-ffff';
  seed('boards',orphan,{title:'Чертёж',folder:'missing',t:7});
  const stale=device({bfolders:[{id:'missing',name:'Старая папка'}],
    bfolderOf:{[room]:'missing',[orphan]:'missing'},recent:[{room:orphan,t:9,title:'Чертёж'}]});
  await stale.sync();
  assert.deepEqual(stale.store.bfolderOf,{[room]:'a'});
  assert.ok(!read().folders.some(f=>f.id==='missing'));
  assert.equal(read().boards.find(b=>b.id===orphan).folder,'');
  await stale.edit('move',room,{folder:'missing'});
  assert.equal(stale.store.bfolderOf[room],'a');
  assert.match(stale.message,/другом устройстве/);
});

test('expired Pro cannot add a folder or file a board, recent boards still sync',async t=>{
  const {server,device,read}=setup(t,()=>false);
  const a=device();await a.sync();
  await a.edit('create','new',{name:'Уроки'});
  assert.match(a.message,/Про/);
  assert.equal(read().folders.length,2);
  await a.edit('move',room,{folder:'b'});
  assert.equal(read().boards[0].folder,'a');
  assert.throws(()=>server.legacyWrite(1,'bfolders','c',{name:'Уроки'}),{status:402});
  a.store.recent.unshift({room:'abcd-efgh-ijkl',t:100,title:'Физика'});
  await a.sync();
  assert.ok(read().boards.some(b=>b.title==='Физика'));
});
