'use strict';
const crypto = require('node:crypto');
const {setTimeout:sleep} = require('node:timers/promises');
const mail = require('./mail');

module.exports = ({q,tx,sha,rnd,now,MIN,limit,okEmail,fail,log,SITE}) => {
  const pending = new Set();
  function address(body) {
    const email=typeof body?.email==='string' ? body.email.trim().toLowerCase() : '';
    if (!okEmail(email) || /[,;<>:"\\()\x00-\x1f\x7f]/.test(email)) throw fail(400,'Проверьте адрес почты');
    return email;
  }
  async function deliver(email,code) {
    const start=now();
    for(let i=0;i<2;i++) {
      try { return await mail.send(email,'code',{code,site:SITE}); }
      catch(e) {
        const transient = (e.responseCode>=400 && e.responseCode<500) ||
          ['ETIMEDOUT','ECONNECTION','ESOCKET','ECONNRESET','EAI_AGAIN','EPIPE'].includes(e.code);
        if (!transient || i || now()-start>9500) throw e;
        log('login-email-retry',{ms:now()-start});
        await sleep(600);
      }
    }
  }
  async function start(email,ip) {
    if (pending.has(email)) throw fail(409,'Запрос уже обрабатывается. Дождитесь ответа.');
    const c=q('SELECT * FROM codes WHERE email=?').get(email);
    const day=new Date().toISOString().slice(0,10);
    if (c?.hash && now()-c.sent<60000)
      throw Object.assign(fail(429,'Код уже запрошен.'),{extra:{wait:Math.ceil((60000-(now()-c.sent))/1000)}});
    const n=c?.day===day?c.n:0;
    if (n>=10) throw fail(429,'Дневной лимит кодов исчерпан. Попробуйте завтра.');
    if (!limit('code-ip:'+ip,20,3600000) || !limit('recipient:'+sha(email),8,3600000))
      throw fail(429,'Слишком много запросов. Попробуйте через час.');
    const code=String(crypto.randomInt(100000,1000000));
    const time=now(), channel='mail';
    pending.add(email);
    try {
      let uncertain=false;
      try { await deliver(email,code); }
      catch(e) {
        uncertain=e.code==='ETIMEDOUT' && e.command==='DATA';
        log('login-send-failure',{channel,ms:now()-time,status:Number(e.responseCode)||0,uncertain});
        if (!uncertain) throw fail(503,'Не удалось отправить код. Попробуйте ещё раз позже.');
      }
      // Never replace a working code on explicit rejection. Only a response
      // confirming acceptance (or an ambiguous timeout) starts the cooldown.
      const sent=now();
      q('INSERT OR REPLACE INTO codes (email,hash,exp,tries,sent,day,n) VALUES (?,?,?,?,?,?,?)')
        .run(email,sha(email+':'+code),sent+10*MIN,0,sent,day,n+1);
      log('login-dispatch',{channel,ms:sent-time,accepted:!uncertain});
      return {ok:!uncertain,uncertain,wait:60};
    } finally { pending.delete(email); }
  }
  function verify(email,code) {
    if (pending.has(email)) throw fail(409,'Дождитесь окончания отправки.');
    const c=q('SELECT * FROM codes WHERE email=?').get(email);
    if (!c?.hash || c.exp<=now()) return {error:'Код устарел. Отправьте новый.',expired:true};
    const locked={error:'Код введён неверно 5 раз. Запросите новый.',expired:true};
    if (c.tries>=5) return locked;
    const value=typeof code==='string'||typeof code==='number' ? String(code).trim() : '';
    if (!/^\d{6}$/.test(value) || sha(email+':'+value)!==c.hash) {
      q('UPDATE codes SET tries=tries+1 WHERE email=?').run(email);
      return c.tries===4 ? locked : {error:'Неверный код',left:4-c.tries};
    }
    return tx(()=>{
      q('UPDATE codes SET hash=NULL WHERE email=?').run(email);
      let user=q('SELECT id FROM users WHERE email=?').get(email)?.id;
      if (!user) user=q('INSERT INTO users (email,created) VALUES (?,?)').run(email,now()).lastInsertRowid;
      const token=rnd();
      q('UPDATE users SET seen=? WHERE id=?').run(now(),user);
      q('INSERT INTO sessions (hash,user,created,seen) VALUES (?,?,?,?)').run(sha(token),user,now(),now());
      return {token,user};
    });
  }
  return {start,verify,address};
};
