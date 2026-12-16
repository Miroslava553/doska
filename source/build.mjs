// Сборка в один самодостаточный HTML-файл: никаких внешних CDN.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import { RELEASE, releaseFor } from './src/changelog.js';

fs.mkdirSync('src/gen', { recursive: true });
fs.copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'src/gen/pdfworker.txt');

// Версия сборки: по ней открытая доска узнаёт, что вышло обновление
const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
const VERSION = `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
const bundle = async (accounts, server = false) => (await esbuild.build({
  entryPoints: ['src/main.js'], bundle: true, format: 'iife', minify: true, write: false,
  target: ['chrome100', 'firefox100', 'safari15'], loader: { '.txt': 'text' }, legalComments: 'none',
  logLevel: 'warning', define: { 'import.meta.url': '""', __VERSION__: JSON.stringify(VERSION), __ACCOUNTS__: String(accounts), __SERVER__: String(server) }, supported: { 'top-level-await': false },
})).outputFiles[0].text;
// Локальная демка всегда гостевая. Реальные аккаунты есть только в серверной сборке.
const jsSite = await bundle(false), jsTest = jsSite, jsLodl = await bundle(true, true);
const js = jsTest;
const mathjax = fs.readFileSync('node_modules/mathjax/es5/tex-svg-full.js', 'utf8');
const css = fs.readFileSync('src/style.css', 'utf8') + '\n' + fs.readFileSync('src/pro.css', 'utf8');
const esc = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const mjConfig = `window.MathJax={loader:{load:[]},startup:{typeset:false},options:{enableMenu:false,enableAssistiveMml:false,enableEnrichment:false},svg:{fontCache:'none'},tex:{packages:{'[+]':['ams','physics','mhchem','cancel','color','boldsymbol']}}};`;

const DATA_ICON = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5c7cfa"/><stop offset="1" stop-color="#4263eb"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><path d="M14 16h36a5 5 0 0 1 5 5v19a5 5 0 0 1-5 5H28l-9 8v-8h-5a5 5 0 0 1-5-5V21a5 5 0 0 1 5-5z" fill="#fff"/><path d="M18 35c4-9 8-9 11-2s7 6 11-4" fill="none" stroke="#4263eb" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="45.5" cy="25" r="3.2" fill="#ff922b"/></svg>')}">`;
const page = (js, links = '', extraCSS = '') => `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>Lodl · онлайн-доска для занятий</title>
${links || DATA_ICON}
<style>${css}${extraCSS}</style>
</head>
<body>
<script>${esc(mjConfig)}</script>
<script>${esc(mathjax)}</script>
<script>${esc(js)}</script>
</body>
</html>`;
fs.mkdirSync('dist', { recursive: true });
const homeCSS = fs.readFileSync('src/home.css', 'utf8');
const art = fs.readFileSync('src/pages/flight-v1.png').toString('base64');
const html = page(jsTest, '', homeCSS.replace('url(flight-v1.png)', 'url(data:image/png;base64,' + art + ')'))
  .replace('<html lang="ru">', '<html lang="ru" data-lodl-home>');
fs.writeFileSync('dist/doska.html', html);
// Сайт для GitHub Pages: та же доска + файл версии
fs.mkdirSync('dist/site', { recursive: true });
fs.writeFileSync('dist/site/index.html', page(jsSite));
fs.writeFileSync('dist/site/version.json', JSON.stringify({ v: VERSION, notes: releaseFor(false) }));
fs.writeFileSync('dist/site/.nojekyll', '');
// страницы с условиями, реквизитами и политикой конфиденциальности
for (const f of ['terms.html', 'privacy.html']) { fs.copyFileSync('src/pages/' + f, 'dist/site/' + f); fs.copyFileSync('src/pages/' + f, 'dist/' + f); }
// Сайт на своём домене с сервером: настоящий вход, оплата через ЮKassa и облако. Лежит в папке lodl/ репозитория, сервер берёт его оттуда.
fs.mkdirSync('dist/lodl', { recursive: true });
// Поисковики и мессенджеры не берут значок, вписанный прямо в страницу, им нужны отдельные файлы по адресу
const SITE_ICONS = `
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/icon-192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="description" content="Онлайн-доска для уроков математики и физики: формулы, графики, фигуры и работа с учеником в реальном времени.">
<meta property="og:description" content="Онлайн-доска для уроков математики и физики: формулы, графики, фигуры и работа с учеником в реальном времени.">
<meta name="google-site-verification" content="AwH7aP7xrHGk9NUxln0t4x_3_SDmjtrOhiZ_kvpiRNs">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Lodl">
<meta property="og:title" content="Lodl · онлайн-доска для занятий">
<meta property="og:image" content="https://lodl.ru/icon-512.png">`;
fs.writeFileSync('dist/lodl/index.html', page(jsLodl, SITE_ICONS, homeCSS));
fs.writeFileSync('dist/lodl/version.json', JSON.stringify({ v: VERSION, notes: releaseFor(true) }));
fs.copyFileSync('src/pages/flight-v1.png', 'dist/lodl/flight-v1.png');
for (const f of ['terms.html', 'privacy.html', 'logo.png', 'favicon.ico', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'robots.txt', 'admin.html']) if (fs.existsSync('src/pages/' + f)) fs.copyFileSync('src/pages/' + f, 'dist/lodl/' + f);
// Когда домен заработает: MOVE_TO=https://lodl.ru node build.mjs — старый адрес на GitHub переносит доски и ведёт на новый
if (process.env.MOVE_TO) {
  const to = process.env.MOVE_TO.replace(/\/$/, '');
  fs.writeFileSync('dist/site/index.html', fs.readFileSync('src/pages/move.html', 'utf8').replaceAll('%TARGET%', to).replaceAll('%HOST%', new URL(to).host));
  fs.writeFileSync('dist/site/version.json', JSON.stringify({ v: VERSION, notes: [], moved: to }));
  console.log('старый адрес ведёт на', to);
}
console.log('version', VERSION, '| dist/doska.html', (html.length / 1024 / 1024).toFixed(2), 'MB; app js', (js.length / 1024).toFixed(0), 'KB');
