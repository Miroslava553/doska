'use strict';

// Only the library index lives here. Lesson contents and material folders are
// separate. A visit can update title/time, never a folder assignment.
module.exports = function library({ db, tx, fail, okId, okRoom, rnd, canOrganize }) {
  db.exec(`CREATE TABLE IF NOT EXISTS library_removed (
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    coll TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(user,coll,id))`);
  const rows = db.prepare("SELECT coll,id,data,t FROM kv WHERE user=? AND coll IN ('bfolders','boards')");
  const boardById = db.prepare("SELECT data,t FROM kv WHERE user=? AND coll='boards' AND id=?");
  const boardCount = db.prepare("SELECT COUNT(*) AS n FROM kv WHERE user=? AND coll='boards'");
  const put = db.prepare('INSERT OR REPLACE INTO kv(user,coll,id,data,size,t) VALUES (?,?,?,?,0,?)');
  const remove = db.prepare('DELETE FROM kv WHERE user=? AND coll=? AND id=?');
  const remember = db.prepare('INSERT OR IGNORE INTO library_removed(user,coll,id) VALUES (?,?,?)');
  const removed = db.prepare('SELECT 1 FROM library_removed WHERE user=? AND coll=? AND id=?');
  const restore = db.prepare('DELETE FROM library_removed WHERE user=? AND coll=? AND id=?');
  const owner = db.prepare('SELECT email FROM users WHERE id=?');
  const bad = () => { throw fail(400, 'Неверные данные списка досок'); };
  const nameOf = value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 30) bad();
    return value.trim();
  };
  const time = t => Number.isSafeInteger(t) && t >= 0 ? t : 0;

  function sync(user, request, legacy = false) {
    const { email, recent = [], edits = [] } = request || {};
    if (!legacy && owner.get(user)?.email !== email) throw fail(409, 'Сменился аккаунт. Обновите страницу.');
    if (!Array.isArray(recent) || !Array.isArray(edits) || recent.length > 200 || edits.length > 500) bad();
    return tx(() => {
      const boards = new Map(), folders = new Map(), conflicts = [];
      for (const row of rows.all(user)) {
        const data = JSON.parse(row.data);
        const {id} = row;
        // Entries written before revision tracking start at the same baseline
        // on every device. Opening a board does not change this revision.
        const rev = data.rev || 'initial';
        if (row.coll === 'bfolders') folders.set(id, {id, name:data.name, rev, t:row.t});
        else boards.set(id, {id, title:data.title || '', folder:data.folder || '', rev, t:time(data.t ?? row.t)});
      }
      function save(map, record) {
        const { id, ...data } = record;
        if (!map.has(id) && map.size >= 2000) throw fail(413, 'Слишком много записей');
        put.run(user, map === boards ? 'boards' : 'bfolders', id, JSON.stringify(data), record.t);
        map.set(id,record);
      }
      function drop(map, id) {
        const coll = map === boards ? 'boards' : 'bfolders';
        remove.run(user,coll,id);
        remember.run(user,coll,id);
        map.delete(id);
      }
      // Repair old dangling links (e.g. the app closed during a many-board delete).
      for (const board of boards.values()) {
        if (board.folder && !folders.has(board.folder)) save(boards,{...board,folder:'',rev:rnd(16)});
      }
      for (const r of recent) {
        if (!okRoom(r?.room) || typeof r.title !== 'string') bad();
        const old = boards.get(r.room);
        if (old && old.t >= time(r.t)) continue;
        if (!old && removed.get(user,'boards',r.room)) {
          continue;
        }
        save(boards,{id:r.room, title:r.title.slice(0,60), t:time(r.t),
          folder:old?.folder || '', rev:old?.rev || 'initial'});
      }
      // An acknowledged later revision also acknowledges the earlier edits
      // leading up to it (e.g. create -> rename sent in a single offline batch).
      // A subscription can expire while a device is offline. Still sync the
      // lessons and allow users to remove or rename their existing folders.
      const allowed = !edits.length || canOrganize(user);
      let needsPro = false;
      const acknowledged = new Set();
      for (let i=edits.length-1;i>=0;i--) {
        const e = edits[i];
        if (!e || !okId(e.token)) bad();
        const map = e.type === 'move' ? boards : folders;
        if (map.get(e.id)?.rev === e.token || acknowledged.has(e.token)) {
          acknowledged.add(e.token);
          if (e.base && e.base !== 'initial') acknowledged.add(e.base);
        }
      }
      for (const edit of edits) {
        if (!okId(edit?.id) || !okId(edit.token) || edit.token === 'initial') bad();
        const {type,id,base,token} = edit;
        const isBoard = type === 'move' || type === 'forget';
        if (isBoard && !okRoom(id)) bad();
        const current = (isBoard ? boards : folders).get(id);
        if (acknowledged.has(token)) continue;
        if (!allowed && (type === 'create' || (type === 'move' && edit.folder))) {
          needsPro = true;
          continue;
        }
        if (type === 'create') {
          if (current || removed.get(user,'bfolders',id)) { conflicts.push(id); continue; }
          save(folders,{id,name:nameOf(edit.name),rev:token,t:Date.now()});
          continue;
        }
        if (type === 'forget') { drop(boards,id); continue; }
        if (!['rename','delete','move'].includes(type)) bad();
        if (!current && type === 'delete') continue;
        if (!current || (!legacy && current.rev !== base)) { conflicts.push(id); continue; }
        if (type === 'rename') {
          save(folders,{id,name:nameOf(edit.name),rev:token,t:Date.now()});
        } else if (type === 'delete') {
          drop(folders,id);
          // Include boards not in this client's recent list. This whole block
          // commits together or rolls back, even on a failed SQLite write.
          for (const board of boards.values()) {
            if (board.folder === id) save(boards,{...board,folder:'',rev:token});
          }
        } else {
          if (edit.folder !== '' && !folders.has(edit.folder)) { conflicts.push(id); continue; }
          save(boards,{...current,folder:edit.folder,rev:token});
        }
      }
      return { boards:[...boards.values()].sort((a,b) => b.t-a.t).slice(0,200),
        folders:[...folders.values()].sort((a,b) => a.t-b.t || a.id.localeCompare(b.id)), conflicts, needsPro };
    });
  }
  // Old tabs still PUT the entire cached board on every visit. Never let
  // these writes set membership or re-create deleted folders.
  function legacyWrite(user, coll, id, data) {
    if (coll === 'boards' && data) {
      if (!okRoom(id)) bad();
      // Opening the editor should only read one row, not scan the library.
      tx(() => {
        const row = boardById.get(user,id);
        const old = row && JSON.parse(row.data);
        const t = time(data.t);
        if (row && time(old.t ?? row.t) >= t) return;
        const reopening = !row && removed.get(user,'boards',id);
        if (reopening && data.reopen !== true) return;
        if (!row && boardCount.get(user).n >= 2000) throw fail(413,'Слишком много записей');
        if (reopening) restore.run(user,'boards',id);
        const entry = {title:String(data.title || '').slice(0,60),t,folder:old?.folder || '',
          rev:reopening ? rnd(16) : old?.rev || 'initial'};
        put.run(user,'boards',id,JSON.stringify(entry),t);
      });
    } else {
      const type = coll === 'boards' ? 'forget' : data ? 'create' : 'delete';
      const result = sync(user,{edits:[{type,id,name:data?.name,token:rnd(16)}]},true);
      if (result.needsPro) throw fail(402, 'Нужна подписка Про');
      if (result.conflicts.length) throw fail(409, 'Обновите страницу для синхронизации папок');
    }
    return {ok:true};
  }
  return {sync,legacyWrite};
};
