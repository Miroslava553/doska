// Chrome, SQLite and an isolated local SMTP server. No external messages.
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {browser,db,errors,shutdown,sleep,until,url} from './network-harness.mjs';
const origin=new URL(url).origin;
const run=Number(process.argv[2]||1);
let emailCode,mailAttempts=0,messages=0,mailReject=false;
const smtp=net.createServer(socket=>{
  let buffer='',data=false,content='';
  socket.on('error',()=>{});
  socket.write('220 example.test ESMTP\r\n');
  socket.on('data',chunk=>{
    buffer+=chunk;
    while(buffer.includes('\r\n')){
      const end=buffer.indexOf('\r\n'),line=buffer.slice(0,end);buffer=buffer.slice(end+2);
      if(data){
        if(line!=='.'){content+=line+'\n';continue}
        data=false; messages++;
        const plain=content.split(/^--[^\n]+$/m).find(part=>/Content-Type: text\/plain/i.test(part))||'';
        const body=plain.slice(plain.indexOf('\n\n')+2);
        const text=/encoding: base64/i.test(plain)?Buffer.from(body,'base64').toString():body.replace(/=\n/g,'');
        emailCode=text.match(/\b[1-9]\d{5}\b/)?.[0];
        socket.write('250 queued\r\n');continue;
      }
      if(/^RCPT/.test(line) && mailReject){socket.write('550 rejected\r\n');continue}
      if(/^RCPT/.test(line) && ++mailAttempts===1 && run>1){
        if(run===2) socket.write('451 try again\r\n'); else socket.destroy();
      }else if(line==='DATA'){data=true;socket.write('354 write data\r\n')}
      else if(line==='QUIT')socket.end('221 bye\r\n');
      else socket.write('250 OK\r\n');
    }
  });
});
smtp.listen(0,'127.0.0.1');await once(smtp,'listening');
Object.assign(process.env,{SMTP_HOST:'127.0.0.1',SMTP_PORT:String(smtp.address().port),MAIL_FROM:'Lodl <test@example.test>'});
const local=globalThis.fetch;
globalThis.fetch=async (target,init)=>{
  assert.equal(new URL(target).hostname,'127.0.0.1');
  return local(target,init);
};
const post=async(path,body,cookie='')=>{
  const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{'X-Lodl':'1','Content-Type':'application/json',cookie},body:JSON.stringify(body)});
  return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
};
const start=body=>post('login/start',body),verify=(body,code)=>post('login/verify',{...body,code});
const widths=[[320,568],[360,740],[390,844],[844,390],[768,1024],[1440,900]];
try{
  const p=await browser(), ev=p.ev;
  const wait=expr=>until(()=>ev(expr),expr,12000);
  const click=async selector=>{
    const ref='document.querySelector('+JSON.stringify(selector)+')';
    await wait('!!'+ref+'?.offsetWidth');
    await ev(ref+'.click()');
  };
  const entry=async value=>{await p.send('Input.insertText',{text:value})};
  const inspect=async name=>{
    for(const [width,height] of widths){
      await p.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<600,deviceScaleFactor:1});
      await sleep(340);
      const issues=await ev(`(()=>{
        const issues=[], pane=document.querySelector('.am-login')||document.querySelector('#start');
        if(!pane)return ['missing'];
        if(pane.matches('.am-login') && (pane.getBoundingClientRect().bottom>innerHeight+1 || pane.getBoundingClientRect().top<0))issues.push('outside viewport');
        if(pane.scrollWidth>pane.clientWidth+1)issues.push('horizontal');
        for(const e of pane.querySelectorAll('button,input,h2,p,.am-err,.am-digits')){
          const r=e.getBoundingClientRect();
          if(!r.width || !r.height)continue;
          if(r.left< -1 || r.right>innerWidth+1 || (e.tagName!=='INPUT' && (e.scrollWidth>e.clientWidth+2 || e.scrollHeight>e.clientHeight+2)))issues.push(e.className);
        }
        const digits=[...pane.querySelectorAll('.am-digit')].map(e=>e.getBoundingClientRect());
        if(digits.some(r=>Math.abs(r.top-digits[0].top)>1||Math.abs(r.width-digits[0].width)>1))issues.push('digit alignment');
        return issues;
      })()`);
      if(process.env.LODL_SHOTS && [320,390,844,1440].includes(width)){
        const shot=await p.send('Page.captureScreenshot',{format:'png'});
        await fs.writeFile(process.env.LODL_SHOTS+'/'+name+'-'+width+'.png',Buffer.from(shot.data,'base64'));
      }
      assert.deepEqual(issues,[],name+' '+width+' '+issues.join(','));
    }
  };
  await p.send('Page.navigate',{url:origin+'/'});
  await wait("!!document.querySelector('.acc-login')");
  await inspect('home');
  await click('.acc-login');
  await wait("!!document.querySelector('#doska-email')");
  assert.equal(await ev("document.querySelectorAll('.am-login input').length"),1);
  assert.equal(await ev("!!document.querySelector('input[type=tel]')"),false);
  await inspect('email');
  const email=run===3?'x'.repeat(62)+'@gmail.com':run===2?'contact@example.test':'lodl-local-test@gmail.com';
  await ev("document.querySelector('#doska-email').focus()");
  await entry(email);await click('.am-login .primary');
  await wait("!!document.querySelector('.am-digit')");
  await inspect('code');
  assert.equal(await ev("document.querySelector('.am-login [role=status]').textContent.includes('Не спам')"),run!==2);
  assert.equal(messages,1);assert.equal(mailAttempts,run===1?1:2);
  assert.match(emailCode||'',/^\d{6}$/);
  await entry('000000');await wait("!!document.querySelector('.am-err').textContent");
  await entry(emailCode);
  await wait("!!document.querySelector('.am-ok-anim')");
  assert.equal((await verify({email},emailCode)).status,400);
  await click('.am-login .primary');await click('.acc-btn');
  await ev("[...document.querySelectorAll('.acc-mi')].find(e=>e.textContent.includes('Выйти')).click()");
  await wait("!!document.querySelector('.acc-login')");
  await click('.acc-login');
  await wait("!!document.querySelector('#doska-email')");
  await ev("document.querySelector('#doska-email').focus()");
  await entry(email);
  // Drop only the response after the real HTTP handler accepted the request.
  await ev(`(()=>{
    const orig=window.fetch;
    window.fetch=async(...args)=>{
      const response=await orig(...args);
      if(args[0]!=='/api/login/start')return response;
      window.fetch=orig;
      if(${run}===1)throw new TypeError('network lost');
      return new Response('',{status:${run}===2?502:504});
    };
  })()`);
  await ev("document.querySelector('.am-form').requestSubmit(); document.querySelector('.am-form').requestSubmit()");
  await wait("!!document.querySelector('.am-digit')");
  await wait("document.querySelector('.am-login [role=status]').textContent.includes('Не получили подтверждение')");
  await inspect('interrupted');
  assert.equal(messages,2);
  assert.equal((await start({email})).status,429);
  await entry(emailCode);
  await wait("!!document.querySelector('.am-ok-anim')");
  assert.equal(await ev("fetch('/api/me').then(r=>r.json()).then(m=>m.email)"),email);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n,1);
  const attack={email:'concurrent@example.test'};
  const r=await Promise.all([start(attack),start(attack)]);
  assert.deepEqual(r.map(x=>x.status).sort(),[200,409]);
  for(let i=0;i<5;i++)assert.equal((await verify(attack,'000000')).status,400);
  assert.equal((await verify(attack,emailCode)).status,400);
  const exp={email:'expired@example.test'};
  await start(exp);db.prepare('UPDATE codes SET exp=0').run();
  assert.equal((await verify(exp,emailCode)).status,400);
  const saved={email:'retry@example.test'};
  assert.equal((await start(saved)).status,200);
  db.prepare('UPDATE codes SET sent=sent-61000 WHERE email=?').run(saved.email);
  mailReject=true;
  assert.equal((await start(saved)).status,503);
  assert.equal((await verify(saved,emailCode)).status,200);
  assert.deepEqual(errors,[]);
  console.log('PASS login',run,'SMTP connections',mailAttempts,'six layouts');
} finally {smtp.close();await shutdown()}
