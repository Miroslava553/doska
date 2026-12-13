import { ICONS as icons } from './icons.js';

// Home and library share the same live list, account controls and undo queue.
export function mountHome({ home, card, hint, legal, nameIn, tplBtn, search, folderButton,
  currentFolder, showFolderMenu, createBoard, joinBoard, feedback }) {
  home.classList.add('flight');
  const main = document.createElement('main');
  main.className = 'flight-main';
  main.innerHTML = `
    <div class="flight-art" aria-hidden="true"></div>
    <div class="flight-intro">
      <h1></h1>
      <p>Онлайн-доска для занятий с репетитором</p>
      <div class="flight-actions">
        <button>${icons.plus}Создать доску</button>
        <button>${icons.link}Подключиться</button>
      </div>
    </div>
    <div class="flight-tools" role="group" aria-label="Панель инструментов"></div>`;
  const topBar = home.querySelector('.home-top');
  topBar.after(main);

  // Each pair gives a natural line break on a phone. Highlight the last word.
  const mottos = [
    ['Сомневаться тоже', 'бывает смело'],
    ['Ошибки', 'не отменяют талант'],
    ['Удивляться', 'никогда не поздно'],
    ['Вопросы меняют', 'целый мир'],
    ['А вдруг всё', 'получится?'],
    ['Всегда найдётся', 'что открыть']
  ];
  const headline = main.querySelector('h1');
  const cycleStart = Date.UTC(2026, 11, 13);
  let midnightTimer;
  function showDailyMotto() {
    clearTimeout(midnightTimer);
    if (!home.isConnected) return;
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    // Count local calendar dates, including days with a daylight-saving change.
    const day = (Date.UTC(y,m,d) - cycleStart) / 86400000;
    const index = ((day % mottos.length) + mottos.length) % mottos.length;
    const [first, second] = mottos[index];
    if (headline.textContent !== first + ' ' + second) {
      const split = second.lastIndexOf(' ') + 1;
      const accent = document.createElement('span');
      accent.textContent = second.slice(split);
      const line = document.createElement('span');
      line.className = 'motto-end';
      line.append(second.slice(0,split),accent);
      headline.replaceChildren(first + ' ',line);
      fitMotto();
    }
    midnightTimer = setTimeout(showDailyMotto, new Date(y,m,d+1) - now);
  }
  function fitMotto() {
    if (!headline.clientWidth) return;
    headline.style.removeProperty('font-size');
    const text = document.createRange();
    text.selectNodeContents(headline);
    const width = text.getBoundingClientRect().width;
    if (width > headline.clientWidth) {
      const size = parseFloat(getComputedStyle(headline).fontSize);
      headline.style.fontSize = size * (headline.clientWidth - 2) / width + 'px';
    }
  }
  showDailyMotto();
  window.addEventListener('resize',fitMotto);
  window.addEventListener('pageshow',showDailyMotto);
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) showDailyMotto();
  });

  function button(parent, label, content, action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label',label);
    b.innerHTML = content;
    b.onclick = action;
    parent.append(b);
    return b;
  }
  function modal(label) {
    const dialog = document.createElement('dialog');
    dialog.className = 'flight-modal';
    dialog.setAttribute('aria-label',label);
    button(dialog,'Закрыть','×',()=>dialog.close()).className='flight-close';
    home.append(dialog);
    return dialog;
  }
  const join = modal('Подключиться к уроку');
  const form = document.createElement('form');
  form.innerHTML = '<h2>Подключиться к уроку</h2><input class="inp" aria-label="Код или ссылка на доску" placeholder="Код или ссылка на доску"><div class="err" role="alert"></div><button class="flight-submit">Подключиться</button>';
  join.append(form);
  const code = form.querySelector('input');
  form.onsubmit = e => {
    e.preventDefault();
    form.querySelector('.err').textContent = joinBoard(code.value);
    code.focus();
  };
  const [createBtn,joinBtn] = main.querySelectorAll('.flight-actions button');
  code.oninput = () => { form.querySelector('.err').textContent = ''; };
  function openDialog(dialog) {
    dialog.append(undoStack);
    dialog.showModal();
    dialog.onclose = () => {
      if (!dialog.open && dialog.contains(undoStack)) document.body.append(undoStack);
    };
  }
  joinBtn.onclick = () => {
    form.querySelector('.err').textContent = '';
    openDialog(join);
    code.focus();
  };

  // Keep the app's original undo buttons and countdown alive across both views.
  // Take the stack into the top layer when a dialog is open.
  const undoStack = document.createElement('div');
  undoStack.className = 'undo-stack flight-undo';
  undoStack.setAttribute('aria-live','polite');
  undoStack.setAttribute('aria-relevant','additions');
  document.body.append(undoStack);
  new ResizeObserver(() => {
    const height = undoStack.offsetHeight;
    document.body.style.setProperty('--undo-space',height ? height + 24 + 'px' : '0px');
  }).observe(undoStack);
  new MutationObserver(records => {
    for (const record of records) for (const bar of record.addedNodes) {
      bar.querySelector('.undo-ring').setAttribute('aria-hidden','true');
      const undo = bar.querySelector('button');
      const message = bar.querySelector('.undo-text');
      message.title = message.textContent;
      undo.setAttribute('aria-label','Отменить удаление — ' + message.textContent);
      undoStack.scrollTop = undoStack.scrollHeight;
      if (home.matches(':focus-within') || document.activeElement === document.body)
        undo.focus({preventScroll:true});
    }
  }).observe(undoStack,{childList:true});

  // A page in the same document. Keep the existing app controls, cloud updates
  // and folder actions rather than copying the board data into a second store.
  const library = document.createElement('main');
  library.className = 'library';
  library.id = 'boards';
  library.hidden = true;
  library.innerHTML = `
    <div class="library-title">
      <h1 tabindex="-1">Мои доски<svg aria-hidden="true" viewBox="0 0 34 31"><path d="M3 16 8 3M13 21 25 8M18 29 32 25"/></svg></h1>
      <button class="new-board">${icons.plus}Создать доску</button>
    </div>
    <div class="library-controls">
      <div class="find-board"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.8"/><path d="m15 15 6 6"/></svg></div>
    </div>`;
  home.append(library);
  library.append(hint,card);
  const controls = library.querySelector('.library-controls');
  tplBtn.setAttribute('aria-label','Создать доску из шаблона');
  controls.append(tplBtn);
  const personal = document.createElement('label');
  personal.className = 'flight-personal';
  personal.append('Ваше имя на доске', nameIn);
  library.append(personal);
  const footer = document.createElement('footer');
  footer.className = 'flight-footer';
  button(footer,'Обратная связь','Обратная связь',feedback);
  footer.append(legal);
  home.append(footer);
  folderButton.append('Новая папка');
  folderButton.setAttribute('aria-label','Новая папка');
  library.querySelector('.library-controls').append(folderButton);
  const list = card.querySelector('.blist');
  const folders = card.querySelector('.bf-row');
  const newBoard = library.querySelector('.new-board');
  const actions = main.querySelector('.flight-actions');
  const naming = document.createElement('form');
  naming.className = 'flight-naming';
  naming.hidden = true;
  naming.innerHTML = `
    <div class="name-line">
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 21l5-1L21 7q1-1 0-2l-2-2q-1-1-2 0L4 16ZM14 6l4 4M4 16l4 4"/></svg>
      <input type="text" aria-label="Название доски" aria-describedby="name-hint" placeholder="Название доски" maxlength="40" autocomplete="off" enterkeyhint="next">
      <button class="name-next">Далее<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></button>
      <button type="button" class="name-cancel" aria-label="Отменить создание" title="Отмена (Esc)"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
    </div>
    <div class="name-hint"><span id="name-hint"></span><span class="name-count"></span></div>`;
  const titleField = naming.querySelector('input');
  const nameHint = naming.querySelector('#name-hint');
  const counter = naming.querySelector('.name-count');
  let nameOrigin;
  function showName(event) {
    nameOrigin = event.currentTarget;
    const inLibrary = nameOrigin === newBoard;
    (inLibrary ? library.querySelector('.library-title') : actions).after(naming);
    if (inLibrary) library.scrollTop = 0;
    actions.hidden = !inLibrary;
    newBoard.hidden = inLibrary;
    naming.hidden = false;
    titleField.value = '';
    titleField.oninput();
    titleField.focus();
  }
  function cancelName(focus = true) {
    if (naming.hidden) return;
    naming.hidden = true;
    actions.hidden = newBoard.hidden = false;
    if (focus) nameOrigin.focus({preventScroll:true});
  }
  titleField.oninput = () => {
    counter.textContent = titleField.value.length + ' / 40';
    const folder = nameOrigin === newBoard && currentFolder();
    nameHint.textContent = folder ? 'В папку «' + folder.name + '»' : 'Можно оставить без названия';
  };
  createBtn.onclick = newBoard.onclick = showName;
  naming.querySelector('.name-cancel').onclick = () => cancelName();
  titleField.addEventListener('keydown',e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    if (!e.repeat) naming.querySelector('.name-next').click();
  });
  naming.onsubmit = e => {
    e.preventDefault();
    const submit = naming.querySelector('.name-next');
    if (naming.hidden || submit.disabled) return;
    submit.disabled = true;
    createBoard(titleField.value.trim());
  };
  // The next card may slide directly under the pointer after a deletion.
  let lastDeletion;
  list.addEventListener('click',e => {
    if (!e.target.closest('.bdel') || !e.detail) return;
    if (lastDeletion && e.timeStamp - lastDeletion.time < 450 &&
        Math.hypot(e.clientX-lastDeletion.x,e.clientY-lastDeletion.y) < 22) {
      e.stopPropagation();
      return;
    }
    lastDeletion = {time:e.timeStamp,x:e.clientX,y:e.clientY};
  },true);
  search.type = 'search';
  search.setAttribute('aria-label','Поиск по названию или коду доски');
  library.querySelector('.find-board').append(search);
  new ResizeObserver(() => {
    search.placeholder = search.clientWidth < 215 ? 'Поиск досок' : 'Название или код доски';
  }).observe(search);
  const backIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H4m7-7-7 7 7 7"/></svg>';
  const myBoards = button(topBar,'Мои доски','',() => {
    if (library.hidden) {
      history.pushState({fromHome:true},'', '#boards');
      switchView();
    } else if (history.state?.fromHome) history.back();
    else {
      history.replaceState(null,'','#home');
      switchView();
    }
  });
  myBoards.className = 'my-boards';
  topBar.querySelector('.acc-ctl').before(myBoards);
  function switchView() {
    if (/^#r=/i.test(location.hash)) return;
    document.querySelectorAll('.bf-menu,.tpl-menu').forEach(menu => menu.remove());
    const open = location.hash === '#boards';
    home.querySelector('dialog[open]')?.close();
    cancelName(false);
    main.hidden = open;
    library.hidden = !open;
    home.classList.toggle('browsing',open);
    home.scrollTop = 0;
    const label = open ? 'На главную' : 'Мои доски';
    myBoards.setAttribute('aria-label',label);
    myBoards.title = label;
    myBoards.innerHTML = (open ? backIcon : icons.folder) + label;
    if (open) library.querySelector('h1').focus({preventScroll:true});
    else {
      fitMotto();
      if (document.readyState === 'complete') myBoards.focus({preventScroll:true});
    }
  }
  switchView();
  window.addEventListener('hashchange',switchView);
  // Back/forward cache restores the actual form, including its disabled button.
  window.addEventListener('pageshow',e=>{
    if (e.persisted) {
      naming.querySelector('.name-next').disabled = false;
      switchView();
    }
  });
  document.addEventListener('keydown',e => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing ||
        document.querySelector('.am-back,.modal,.acc-menu,dialog[open]')) return;
    const menu = document.querySelector('.bf-menu');
    if (menu) { menu.remove(); return; }
    if (!naming.hidden) { e.preventDefault(); cancelName(); return; }
    if (library.hidden) return;
    if (e.target === search && search.value) return;
    myBoards.click();
  });

  // Tiny notebook stamps, stable per room even after a search or deletion.
  const stamps = [
    '<path d="M4 28 51 7 35 48 24 33 51 7 16 30 18 42 24 33M4 28 16 30"/><path d="M36 8 42 5M49 17 53 15"/>',
    '<circle cx="28" cy="28" r="16"/><path d="M12 27C-12 48 24 36 37 29S61 9 42 16M5 10h8m-4-4v8m34 30h7m-3-4v8M25 17q-5 2-6 6"/>',
    '<path d="M4 44 24 11 45 44ZM33 25l5-8 15 27H41M16 25l6 2 4-5 5 3M24 11V2l11 3-11 3"/>',
    '<path d="m9 37 29-29q4-4 8 0l3 3q4 4 0 8L20 48 6 51ZM10 37l10 11m14-36 11 11M14 41l24-24M6 51l7-2-5-5Z"/>',
    '<path d="m6 37 44-1-8 9H15ZM26 6 10 31h16ZM31 12v19h15ZM5 50q6-5 12 0t12 0 12 0 11 0"/>',
    '<path d="M7 16 30 4 49 17 29 44ZM30 4l-1 40M7 16l42 1M29 44q-3 10-10 5t-12 2M21 49l-3-6-4 9Z"/>'
  ];
  const roomStamps = new Map();
  function decorateBoards() {
    for (const row of list.querySelectorAll('.brow')) {
      const open = row.querySelector('.bopen');
      if (open.querySelector('.stamp')) continue;
      const room = row.querySelector('.bmeta').textContent.split(' · ')[0];
      const title = row.querySelector('.bname').textContent;
      if (!roomStamps.has(room)) roomStamps.set(room,roomStamps.size % stamps.length);
      const index = roomStamps.get(room);
      open.insertAdjacentHTML('afterbegin',`<svg class="stamp stamp-${index}" aria-hidden="true" viewBox="0 0 56 56">${stamps[index]}</svg>`);
      const del = row.querySelector('.bdel');
      del.innerHTML = icons.trash;
      del.setAttribute('aria-label','Удалить доску «' + title + '» ' + room);
      row.querySelector('.bmove').setAttribute('aria-label','Переложить доску «' + title + '» в папку');
    }
    const empty = list.querySelector('.empty-list');
    search.disabled = !!empty;
    if (empty) {
      search.value = '';
      empty.textContent = 'Здесь появятся доски, которые вы создадите или откроете';
      empty.insertAdjacentHTML('afterbegin',`<svg class="stamp" aria-hidden="true" viewBox="0 0 56 56">${stamps[0]}</svg>`);
    }
  }
  new MutationObserver(decorateBoards).observe(list,{childList:true});
  decorateBoards();

  // Expose the native folder context menu to touch and keyboard users too.
  const folderMore = button(card,'Действия с папкой','•••',() => {
    showFolderMenu(folderMore);
  });
  folderMore.className = 'folder-more';
  const folderStrip = document.createElement('div');
  folderStrip.className = 'folder-strip';
  folders.before(folderStrip);
  folderStrip.append(folders,folderMore);
  function paintFolders() {
    folderButton.hidden = false;
    folderStrip.hidden = folders.hidden;
    folderMore.hidden = !folders.querySelector('.bf-chip.on:not(:first-child)');
    if (!naming.hidden) titleField.oninput();
  }
  // The native row may render while the library is still hidden. Reveal the
  // selected folder after layout, without scrolling the page or stealing focus.
  function revealFolder() {
    const active = folders.querySelector('.bf-chip.on');
    if (!active || !folders.clientWidth) return;
    const row = folders.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    const edge = Math.min(row.width * .15, (row.width - item.width) / 2);
    if (item.left < row.left + edge || item.right > row.right - edge) {
      folders.scrollLeft += (item.left + item.right - row.left - row.right) / 2;
    }
  }
  new ResizeObserver(revealFolder).observe(folders);
  new MutationObserver(() => requestAnimationFrame(revealFolder)).observe(folders,{childList:true});
  new MutationObserver(paintFolders).observe(folders,{childList:true});
  new MutationObserver(paintFolders).observe(list,{childList:true});
  paintFolders();

  // A sketch in the margin. Selection is local to this toolbar.
  const tools = main.querySelector('.flight-tools');
  tools.innerHTML = `
    <svg class="sketch-frame" aria-hidden="true" viewBox="0 0 612 84" preserveAspectRatio="none">
      <defs>
        <pattern id="flight-hatch" width="17" height="10" patternUnits="userSpaceOnUse">
          <path d="M-7 11 5 -1M-2 12 10 -1M4 11 16 -1M9 12 21 -1M15 12 27 -1" stroke="#5169f3" stroke-width="1.25"/>
        </pattern>
      </defs>
      <path d="M5 68Q8 91 40 90L579 89Q606 88 607 72L584 65Z" fill="url(#flight-hatch)" opacity=".74"/>
      <path d="M1 47Q0 3 28 2C113 -2 127 0 171 1S235 0 302 2C407 3 535 -3 582 1Q611 1 611 38Q614 81 584 82C478 86 415 82 332 83S102 81 26 83Q-2 84 1 47Z"
        fill="#fff" stroke="#192975" stroke-width="2.1"/>
      <path d="M-10 9Q14 2 62 2M11 -9Q0 35 4 91M-8 83Q29 85 106 81M527 2Q610 1 623 6M601 -10Q608 8 611 40L612 88M545 84Q602 83 624 77M18 5Q79 -3 189 2T432 1M9 76Q12 86 78 84L459 83"
        stroke="#4b5ad5" stroke-width="1.35" opacity=".58"/>
    </svg>`;

  const drawings = {
    select: ['Стрелка', `<path d="M10 6Q26 16 42 27L29 29 38 43 31 47 22 32 15 42Q12 22 10 6Z"/>
      <path class="fine" d="M9 5 40 27M14 41 22 31 30 47"/>`],
    pen: ['Ручка', `<path d="M6 46 10 32Q24 19 36 6Q40 1 43 5L48 10Q51 13 47 17L20 43Z"/>
      <path d="M10 32 20 43M33 10 44 20M7 45 12 44 8 40Z"/>
      <path class="fine" d="M12 35 36 12M18 40 41 18M39 6 36 10M41 6 37 12M44 8 39 14M46 11 42 16M46 14 44 17M6 48 10 31 34 8"/>`],
    eraser: ['Ластик', `<path d="M5 31 29 7Q32 4 35 7L46 17Q49 20 46 23L24 45Q21 49 17 46L5 36Q2 33 5 31Z"/>
      <path d="M14 22 32 37"/><path class="fine" d="M4 33 30 6M6 37 10 28M8 39 14 24M11 41 16 26M14 43 19 28M17 45 22 30M19 46 25 32M23 45 27 34M27 42 29 37"/>`],
    shapes: ['Фигуры', `<path d="M34 20V5Q18 4 4 5V34Q13 35 20 34"/>
      <path d="M35 20C54 20 55 48 36 49S14 21 35 20Z"/>
      <path class="fine" d="M2 5 35 4 34 19M5 3 4 36M22 30Q26 15 43 22"/>`],
    text: ['Текст', `<path d="M11 16 11 10Q27 11 41 10L41 16M26 11 26 41M19 41 33 41"/>
      <path class="fine" d="M10 9 42 11M24 13 25 42M18 42 34 41"/>`]
  };
  const rays = '<path class="rays" d="M-3 6 -9 0M3 1 0 -8M11 0 13 -8"/>';
  const shading = '<path class="shading" d="M-6 34Q15 6 27 7L53 5Q63 7 59 20L40 46Q34 52 16 51L-3 53Q-12 51-6 34Z" fill="url(#flight-hatch)"/>';
  function choice(group,label,content,selected) {
    const b=button(tools,label,`<svg aria-hidden="true" viewBox="0 0 52 52">${content}${rays}</svg>`,()=>{
      for(const other of tools.querySelectorAll('[data-group="'+group+'"]')){
        other.setAttribute('aria-pressed',String(other===b));
      }
    });
    b.dataset.group=group;
    b.setAttribute('aria-pressed',String(selected));
    return b;
  }
  for(const [id,[label,path]] of Object.entries(drawings)){
    const b=choice('tool',label,shading+'<g class="sketch-mark">'+path+'</g>',id==='pen');
    b.dataset.tool=id;
  }
  tools.insertAdjacentHTML('beforeend','<svg class="sketch-divider" aria-hidden="true" viewBox="0 0 6 54"><path d="M2 2Q4 25 3 52M3 5 4 50"/></svg>');
  for(const [paint,label] of [['#2449f6','Синий'],['#ff7b12','Оранжевый']]){
    const b=choice('color',label,`<g class="sketch-mark">
      <path class="swatch-ring" d="M25 2C57 1 58 49 27 50S-6 3 25 2Z"/>
      <path d="M26 6C51 6 54 44 27 46S-1 7 26 6Z" fill="currentColor" stroke-width="1.6"/>
      <path d="M9 20 21 8M7 28 28 7M8 32 33 8M10 36 37 10M13 39 40 13M16 42 43 16M22 44 44 20M27 45 45 26M33 44 45 31"
        stroke="white" opacity=".42" stroke-width="1.5"/>
    </g>`,label==='Синий');
    b.style.color=paint;
  }
}
