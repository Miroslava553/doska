import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
// Офлайн-сборка: доска работает без сервера и аккаунта, а формы ниже — только макет.
const board = fs.readFileSync(path.join(dir, '../source/dist/doska.html'), 'utf8');

const style = `<style id="auth-preview-style">
.auth-preview-register{height:34px;padding:0 15px;border:1px solid #cdd6ff;border-radius:17px;background:#fff;color:#4263eb;font-size:13.5px;font-weight:600;white-space:nowrap;cursor:pointer}
.auth-preview-register:hover{background:#f0f3ff}
.auth-preview-backdrop{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:16px;background:rgba(20,25,48,.48);backdrop-filter:blur(4px);overflow-y:auto}
.auth-preview-backdrop[hidden],.auth-preview-confirm[hidden],.auth-preview-error:empty,.auth-preview-message[hidden]{display:none!important}
.auth-preview-card{position:relative;width:min(410px,100%);max-height:calc(100vh - 32px);overflow-y:auto;padding:28px;background:#fff;border-radius:22px;box-shadow:0 20px 70px #171e3760;color:#15171a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif}
.auth-preview-close{position:absolute;top:15px;right:15px;width:32px;height:32px;border:0;border-radius:50%;background:#f1f3f5;color:#495057;font-size:22px;line-height:1;cursor:pointer}
.auth-preview-close:hover{background:#e9ecef}
.auth-preview-badge{display:inline-block;margin-bottom:12px;padding:6px 10px;border-radius:9px;background:#fff9db;color:#795b00;font-size:12px;font-weight:600}
.auth-preview-card h2{margin:4px 0 6px;font-size:23px;letter-spacing:-.02em}
.auth-preview-sub{margin:0 0 18px;color:#657080;font-size:14px;line-height:1.45}
.auth-preview-tabs{display:grid;grid-template-columns:1fr 1fr;gap:3px;margin:0 0 18px;padding:4px;border-radius:12px;background:#f0f2f6}
.auth-preview-tabs button{height:35px;border:0;border-radius:9px;background:transparent;color:#586272;font-size:13.5px;font-weight:600;cursor:pointer}
.auth-preview-tabs button[aria-selected="true"]{background:white;color:#15171a;box-shadow:0 1px 4px #19233420}
.auth-preview-card label{display:block;margin:14px 0 6px;font-size:13px;font-weight:650}
.auth-preview-card input{box-sizing:border-box;width:100%;height:46px;padding:0 13px;border:1.5px solid #dee2e6;border-radius:12px;background:#f8f9fa;color:#15171a;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;outline:0}
.auth-preview-card input:focus{border-color:#4c6ef5;background:white;box-shadow:0 0 0 4px #4c6ef522}
.auth-preview-card input[aria-invalid="true"]{border-color:#e85a64;background:#fffafa}
.auth-preview-pass{position:relative}
.auth-preview-pass input{padding-right:79px}
.auth-preview-show{position:absolute;top:5px;right:7px;height:36px;padding:0 7px;border:0;background:transparent;color:#4c6ef5;font-size:12px;font-weight:600;cursor:pointer}
.auth-preview-hint{margin:6px 0 0;color:#7b8491;font-size:12px;line-height:1.4}
.auth-preview-error{margin:6px 0 0;color:#d6333f;font-size:12px;line-height:1.4}
.auth-preview-submit{width:100%;height:47px;margin-top:20px;border:0;border-radius:12px;background:#4c6ef5;color:#fff;font-size:15px;font-weight:650;cursor:pointer}
.auth-preview-submit:hover{background:#4263eb}
.auth-preview-message{margin-top:13px;padding:11px 12px;border-radius:10px;background:#ebfbee;color:#236b38;font-size:12.5px;line-height:1.45}
.auth-preview-foot{margin:15px 0 0;color:#868e96;font-size:12px;line-height:1.45;text-align:center}
@media(max-width:480px){.auth-preview-card{padding:24px 20px}.auth-preview-register{padding:0 10px;font-size:12.5px}}
</style>`;

const overlay = `<div id="auth-preview-backdrop" class="auth-preview-backdrop" hidden>
  <section class="auth-preview-card" role="dialog" aria-modal="true" aria-labelledby="auth-preview-title">
    <button class="auth-preview-close" type="button" aria-label="Закрыть">×</button>
    <span class="auth-preview-badge">Демо · данные не отправляются</span>
    <h2 id="auth-preview-title">Войти в Lodl</h2>
    <p class="auth-preview-sub">Доской можно пользоваться и без аккаунта.</p>
    <div class="auth-preview-tabs" role="tablist" aria-label="Аккаунт">
      <button type="button" role="tab" data-auth-mode="login" aria-selected="true">Войти</button>
      <button type="button" role="tab" data-auth-mode="register" aria-selected="false">Зарегистрироваться</button>
    </div>
    <form id="auth-preview-form" novalidate autocomplete="off">
      <label for="auth-preview-email">Электронная почта</label>
      <input id="auth-preview-email" type="email" inputmode="email" placeholder="name@example.com" aria-describedby="auth-preview-email-error">
      <p id="auth-preview-email-error" class="auth-preview-error" aria-live="polite"></p>
      <label for="auth-preview-password">Пароль</label>
      <div class="auth-preview-pass"><input id="auth-preview-password" type="password" placeholder="Введите пароль" aria-describedby="auth-preview-password-error"><button class="auth-preview-show" type="button" data-for="auth-preview-password">Показать</button></div>
      <p id="auth-preview-password-error" class="auth-preview-error" aria-live="polite"></p>
      <div id="auth-preview-confirm" class="auth-preview-confirm" hidden>
        <p class="auth-preview-hint">Не менее 8 символов.</p>
        <label for="auth-preview-repeat">Повторите пароль</label>
        <div class="auth-preview-pass"><input id="auth-preview-repeat" type="password" placeholder="Повторите пароль" aria-describedby="auth-preview-repeat-error"><button class="auth-preview-show" type="button" data-for="auth-preview-repeat">Показать</button></div>
        <p id="auth-preview-repeat-error" class="auth-preview-error" aria-live="polite"></p>
      </div>
      <button class="auth-preview-submit" type="submit">Войти</button>
    </form>
    <div id="auth-preview-message" class="auth-preview-message" role="status" hidden></div>
    <p class="auth-preview-foot">Закройте окно, чтобы продолжить работу на доске без входа.</p>
  </section>
</div>`;

const script = `<script id="auth-preview-script">
(() => {
  const $ = (id) => document.getElementById('auth-preview-' + id);
  const backdrop = $('backdrop');
  const form = $('form');
  let mode = 'login';
  let previousFocus = null;
  function clearErrors() {
    for (const id of ['email', 'password', 'repeat']) {
      $(id).removeAttribute('aria-invalid');
      $(id + '-error').textContent = '';
    }
    $('message').hidden = true;
  }
  function switchMode(next) {
    mode = next;
    clearErrors();
    $('title').textContent = mode === 'login' ? 'Войти в Lodl' : 'Создать аккаунт';
    $('confirm').hidden = mode !== 'register';
    form.querySelector('.auth-preview-submit').textContent = mode === 'login' ? 'Войти' : 'Зарегистрироваться';
    $('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    for (const tab of backdrop.querySelectorAll('[data-auth-mode]')) tab.setAttribute('aria-selected', String(tab.dataset.authMode === mode));
  }
  function open(next) {
    previousFocus = document.activeElement;
    form.reset();
    switchMode(next);
    backdrop.hidden = false;
    $('email').focus();
  }
  function close() {
    backdrop.hidden = true;
    form.reset();
    clearErrors();
    previousFocus?.focus?.();
  }
  function attachButtons() {
    const login = document.querySelector('.home-top .acc-login');
    if (!login || login.dataset.authPreview) return;
    login.dataset.authPreview = '1';
    login.addEventListener('click', (event) => { event.stopImmediatePropagation(); open('login'); }, true);
    const register = document.createElement('button');
    register.className = 'auth-preview-register';
    register.type = 'button';
    register.textContent = 'Зарегистрироваться';
    register.addEventListener('click', () => open('register'));
    login.after(register);
  }
  new MutationObserver(attachButtons).observe(document.body, { childList: true, subtree: true });
  attachButtons();
  backdrop.querySelector('.auth-preview-close').addEventListener('click', close);
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', (event) => { if (!backdrop.hidden && event.key === 'Escape') close(); });
  backdrop.querySelectorAll('[data-auth-mode]').forEach((tab) => tab.addEventListener('click', () => switchMode(tab.dataset.authMode)));
  backdrop.querySelectorAll('.auth-preview-show').forEach((button) => button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.for);
    input.type = input.type === 'password' ? 'text' : 'password';
    button.textContent = input.type === 'password' ? 'Показать' : 'Скрыть';
  }));
  for (const id of ['email', 'password', 'repeat']) $(id).addEventListener('input', () => { $(id).removeAttribute('aria-invalid'); $(id + '-error').textContent = ''; });
  function invalid(id, text) {
    $(id).setAttribute('aria-invalid', 'true');
    $(id + '-error').textContent = text;
    $(id).focus();
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearErrors();
    const email = $('email').value.trim(), password = $('password').value;
    if (!email) return invalid('email', 'Введите адрес почты.');
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(email)) return invalid('email', 'Проверьте адрес почты.');
    if (!password) return invalid('password', 'Введите пароль.');
    if (mode === 'register' && password.length < 8) return invalid('password', 'Нужно не менее 8 символов.');
    if (mode === 'register' && !$('repeat').value) return invalid('repeat', 'Повторите пароль.');
    if (mode === 'register' && password !== $('repeat').value) return invalid('repeat', 'Пароли не совпадают.');
    $('message').textContent = mode === 'register' ? 'Это демо формы. Аккаунт не создан, письмо не отправлено.' : 'Это демо формы. Вход не выполнен.';
    $('message').hidden = false;
    $('password').value = '';
    $('repeat').value = '';
  });
})();
</script>`;

if (!board.includes('</head>') || !board.includes('</body>')) throw new Error('Не найдены точки вставки в сборке Lodl');
const preview = board.replace('<html lang="ru">', '<html lang="ru" data-board-demo>')
  .replace(/"(terms|privacy)\.html(#[\w-]+)?"/g, '"https://lodl.ru/$1.html$2"')
  .replace('</head>', style + '\n</head>')
  .replace('</body>', overlay + '\n' + script + '\n</body>');
fs.writeFileSync(path.join(dir, 'auth-preview.html'), preview);
console.log('Демо собрано:', path.join(dir, 'auth-preview.html'));
