// Folder edits are explicit. A saved copy of the list is never an instruction
// to re-create a missing folder or to move a board back into it.
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const empty = () => ({ versions: {}, edits: [] });
const ref = (type,id) => (type === 'move' || type === 'forget' ? 'b:' : 'f:') + id;

// Guest boards are imported as before on the first sign-in. On a shared
// computer never upload another known owner's recent list to a new account.
export function selectLibrary(LS, email) {
  if (!email) return;
  const previous = LS.get('libraryOwner','');
  if (previous === email) return;
  if (previous) {
    const defaults = {recent:[],bfolders:[],bfolderOf:{},bfolderCur:''};
    const cache = Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,LS.get(k,v)]));
    LS.set('shelf:'+previous,cache);
    if (!same(LS.get('shelf:'+previous,null),cache)) return;
    const next = LS.get('shelf:'+email,defaults);
    for (const k of Object.keys(defaults)) LS.set(k,next[k]);
  }
  LS.set('libraryOwner',email);
}

export function librarySync(LS, { email, request, render, status }) {
  const key = owner => 'library:' + owner;
  const state = owner => LS.get(key(owner), empty());
  let running, repeat = false;

  function edit(type, id, fields = {}, detached = []) {
    const owner = email();
    if (!owner) return;
    const data = state(owner);
    const target = ref(type,id);
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('');
    data.edits.push({ type, id, base:data.versions[target] || 'initial', token, ...fields });
    data.versions[target] = token;
    for (const room of detached) data.versions[ref('move',room)] = token;
    // Persist before the request so closing the tab or losing a response
    // doesn't turn the optimistic view into the only record of this edit.
    LS.set(key(owner),data);
    if (state(owner).edits.at(-1)?.token !== token) {
      status('Не удалось записать изменение. Освободите место в браузере.');
      return;
    }
    return sync();
  }

  async function exchange(owner) {
    if (owner !== email()) return;
    if (LS.get('libraryOwner',owner) !== owner) {
      status('Не удалось переключить список досок. Освободите место в браузере.');
      return;
    }
    const local = LS.get('recent', []);
    const before = state(owner);
    const edits = before.edits.slice(0,500);
    const recent = local.filter(r => /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(r?.room))
      .slice(0,200).map(r => ({ room:r.room, t:r.t, title:String(r.title || '').slice(0,60) }));
    const snapshot = await request({email:owner,recent,edits});
    if (owner !== email() || owner !== LS.get('libraryOwner',owner)) return;
    const live = state(owner);
    // A second tab may have sent these edits already. Never apply the older
    // response over a more recent snapshot or an unacknowledged local edit.
    const sent = new Set(edits.map(e => e.token));
    const pending = live.edits.filter(e => !sent.has(e.token));
    if (pending.length || !same(local,LS.get('recent',[])) || !same(live,before)) {
      if (pending.length !== live.edits.length) LS.set(key(owner),{...live,edits:pending});
      repeat = true;
      return;
    }
    const versions = {}, placement = {};
    const folders = snapshot.folders.map(({id,name,rev}) => {
      versions[ref('rename',id)] = rev;
      return {id,name};
    });
    const rows = snapshot.boards.map(({id,t,title,folder,rev}) => {
      versions[ref('move',id)] = rev;
      if (folder) placement[id] = folder;
      return {room:id,t,title};
    });
    let changed = false;
    for (const [k,v] of [['recent',rows],['bfolders',folders],['bfolderOf',placement]]) {
      if (!same(LS.get(k,null),v)) { LS.set(k,v); changed = true; }
    }
    if (edits.length || !same(versions,before.versions)) LS.set(key(owner),{versions,edits:[]});
    if (changed) render();
    status(snapshot.needsPro ? 'Для создания папок и переноса в них досок нужен Про. Изменения папок не сохранены.' :
      snapshot.conflicts.length ? 'Папки изменились на другом устройстве. Показана версия с сервера.' : '');
  }

  function sync() {
    if (!email()) return;
    if (running) { repeat = true; return running; }
    running = (async () => {
      do {
        repeat = false;
        const owner = email();
        if (!owner) break;
        try {
          // Serialize same-origin tabs when Web Locks are available. Revision
          // checks on the server remain authoritative across devices.
          const locks = globalThis.navigator?.locks;
          if (locks) await locks.request('lodl-library', () => exchange(owner));
          else await exchange(owner);
        } catch (e) {
          if (owner === email()) status(e.status === 413 || e.status === 409 ? e.message :
            'Список досок не синхронизирован. Повторим автоматически.');
        }
      } while (repeat);
    })().finally(() => { running = null; });
    return running;
  }
  return {edit,sync};
}
