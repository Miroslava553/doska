'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { attach } = require('../server/relay.js');

// The preview serves only the demo and the same room relay used by Lodl.
function previewServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!['/', '/auth-preview.html'].includes(url.pathname)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(path.join(__dirname, 'auth-preview.html')).on('error', () => res.destroy()).pipe(res);
  });
  attach(server);
  return server;
}
module.exports = { previewServer };
if (require.main === module) previewServer().listen(4179, '127.0.0.1');
