// The cloud uses batched HTTP writes; ink must never wait for these.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { setImmediate as settle } from 'node:timers/promises';
import * as Y from 'yjs';
import { boardSync } from '../src/cloud.js';

function setup(t, codes=[]) {
  const events=new EventTarget();
  globalThis.addEventListener=events.addEventListener.bind(events);
  globalThis.removeEventListener=events.removeEventListener.bind(events);
  globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible'});
  const doc=new Y.Doc(), copy=new Y.Doc(), writes=[], states=[];
  const now=Date.now();
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    if(options.method==='GET') return new Response(new Uint8Array());
    const status=codes.shift()||200;
    writes.push({at:Date.now()-now,status,keepalive:options.keepalive});
    if(status===200) Y.applyUpdate(copy,options.body);
    return new Response('{}',{status});
  });
  const sync=boardSync('test',doc,{onState:s=>states.push(s)});
  const tick=async ms=>{t.mock.timers.tick(ms);await settle()};
  const edit=i=>doc.getMap('items').set('n',i);
  const hide=()=>{document.visibilityState='hidden';document.dispatchEvent(new Event('visibilitychange'))};
  t.after(()=>{sync.stop();doc.destroy();copy.destroy()});
  return {edit,hide,tick,states,writes,sync,copy};
}

test('first write, steady rate, hidden tab and latest contents',async t=>{
  const {edit,hide,tick,writes,copy}=setup(t);
  await settle();
  edit(1);await tick(2499);assert.equal(writes.length,0);
  await tick(1);
  for(let i=2;i<=16;i++){edit(i);await tick(1000)}
  assert.deepEqual(writes.map(r=>r.at),[2500,9500,16500]);
  edit(17);hide();await settle();
  assert.equal(writes.at(-1).keepalive,true);
  assert.equal(copy.getMap('items').get('n'),17);
});

test('retry includes edits made after unsuccessful POST',async t=>{
  const {edit,tick,writes,copy}=setup(t,[503,200]);
  await settle();
  edit(1);await tick(2500);edit(2);await tick(7000);
  assert.equal(writes.length,2);
  assert.equal(copy.getMap('items').get('n'),2);
});

for (const status of [401,413]) test('no automatic replay of rejected data after '+status,async t=>{
  const {edit,tick,writes,sync}=setup(t,[status]);
  await settle();
  edit(1);await tick(2500);edit(2);await tick(7000);
  assert.equal(writes.length,1);
  assert.ok(sync.pending()>0);
});
