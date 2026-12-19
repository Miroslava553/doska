'use strict';
const { isMainThread, parentPort, Worker } = require('node:worker_threads');

if (!isMainThread) {
  const Y = require('yjs');
  parentPort.on('message', ({ old, update, max }) => {
    try {
      const merged = old ? Y.mergeUpdates([old, update]) : update;
      if (merged.length > max) return parentPort.postMessage({ status:413 });
      const doc = new Y.Doc();
      try { Y.applyUpdate(doc, merged); } finally { doc.destroy(); }
      parentPort.postMessage({ merged });
    } catch { parentPort.postMessage({ status:400 }); }
  });
}

// Keep SQLite on its existing connection. Serialize the entire read/merge/write
// sequence, including concurrent requests for the same board. A failed worker
// must never commit a partial state or leave the request queue hanging.
module.exports = function createBoardStore(db, max, fail, log) {
  const load = db.prepare('SELECT state FROM boards WHERE room = ?');
  const save = db.prepare('INSERT OR REPLACE INTO boards (room, state, size, t) VALUES (?,?,?,?)');
  let worker, tail = Promise.resolve(), bytes = 0, pending = 0;
  function merge(old, update) {
    return new Promise((resolve,reject) => {
      const w = worker ||= new Worker(__filename);
      w.ref();
      const done = () => {
        clearTimeout(timeout);
        w.off('message', reply); w.off('exit', crash); w.off('error', crash);
        w.unref();
      };
      const crash = () => {
        done();
        worker = null;
        w.terminate().catch(()=>{});
        reject(fail(503,'Сохранение временно недоступно'));
      };
      const reply = result => { done(); resolve(result); };
      const timeout = setTimeout(crash, 20000);
      w.once('message',reply); w.once('exit',crash); w.once('error',crash);
      try { w.postMessage({old,update,max}); } catch { crash(); }
    });
  }
  const active = new Map();
  async function store(room,update) {
    if (pending >= 64 || bytes + update.length > 2*max) throw fail(503,'Повторите сохранение позже');
    bytes += update.length; pending++;
    const queued = Date.now();
    const task = tail.then(async () => {
      const start = Date.now();
      const { merged, status } = await merge(load.get(room)?.state,update);
      if (status === 413) throw fail(413,'Доска слишком большая');
      if (!merged) throw fail(400,'Повреждённые данные доски');
      const writing = Date.now();
      save.run(room,merged,merged.length,writing);
      const end = Date.now();
      if (end-queued > 200) log('board-save-ms',{queue:start-queued,merge:writing-start,db:end-writing,bytes:merged.length});
      return {ok:true,size:merged.length};
    });
    const settled = tail = task.catch(()=>{});
    active.set(room,settled);
    try { return await task; } finally {
      if (active.get(room) === settled) active.delete(room);
      pending--; bytes -= update.length;
    }
  }
  // A reload can overtake a keepalive save. Don't delay unrelated rooms.
  store.wait = room => room === undefined ? tail : active.get(room);
  return store;
};
