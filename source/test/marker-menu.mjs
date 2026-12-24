import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {browser, until, sleep, errors, room, url, shutdown} from './network-harness.mjs';
const run=Number(process.argv[2]||1);
const [width,height,side]=[[1440,900,'top'],[1280,800,'left'],[1000,720,'bottom']][run-1];
try {
  const [a,b]=await Promise.all([browser(),browser()]);
  const both=fn=>Promise.all([a,b].map(fn));
  await both(p=>p.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1}));
  await a.ev(`localStorage.setItem('doska:prefs',JSON.stringify({barPos:'${side}',hlColor:'#fab005'}))`);
  await both(async p=>{
    await p.send('Page.reload');
    await until(()=>p.ev('!!window.__doska && !window.d && !!document.querySelector(".page.on")'),'reload');
    await p.ev('window.d=__doska;true');
  });
  const views=await both(p=>p.ev('d.S.view'));
  assert.deepEqual(views[0],views[1]);
  await both(p=>p.ev("d.hub.startedAt=Date.now();d.hub.startRelay('"+room+"');true"));
  await until(async()=>(await both(p=>p.ev("d.hub.status().peers[0]?.primary"))).every(k=>k==='relay'),'relay');
  const shot=async(name,clip)=>{
    if(!process.env.LODL_SHOTS)return;
    const r=await a.send('Page.captureScreenshot',{format:'png',clip:{...clip,scale:1}});
    await fs.writeFile(process.env.LODL_SHOTS+'/'+name+run+'.png',Buffer.from(r.data,'base64'));
  };
  const rect=async sel=>{
    const r=await a.ev(`(()=>{const e=document.querySelector('${sel}'); if(!e)return; e.scrollIntoView({block:'nearest',inline:'nearest'});return e.getBoundingClientRect().toJSON()})()`);
    assert.ok(r?.width,sel);return r;
  };
  const center=async sel=>{const r=await rect(sel);return [r.x+r.width/2,r.y+r.height/2]};
  const hover=(x,y)=>a.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,pointerType:'pen',button:'none',buttons:0});
  const tap=async sel=>{
    const xy=await center(sel);
    await hover(...xy);
    await a.pen('mousePressed',...xy);
    await a.pen('mouseReleased',...xy);
    await sleep(70);
  };
  const open=()=>a.ev('!!document.querySelector(".pop[data-grp]")');
  const tool=id=>'.toolbar [data-grp="size:'+id+'"]';
  const away=async()=>{
    await hover(870,425);
    await until(async()=>!await open(),'pen closes without contact',700);
    assert.ok(!await a.ev('!!document.querySelector(".pop-bridge")'));
  };
  await sleep(400);
  const extraMenus=['.toolbar [data-grp="shapes"]'];
  if(await a.ev("!!document.querySelector('.toolbar .cur-color')?.offsetWidth"))extraMenus.push('.toolbar .cur-color');
  for(const anchor of extraMenus) {
    await tap(anchor);
    assert.ok(await open(),anchor);
    // Simulate a stylus moving out of sensing range before entering the menu.
    await a.ev(`document.querySelector('${anchor}').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'pen',relatedTarget:null}))`);
    await sleep(400);
    assert.ok(await open(),'brief loss of proximity');
    await hover(...await center('.pop[data-grp]'));
    await hover(width-55,height-120);
    await until(async()=>!await open(),anchor+' closes',750);
  }
  for(const id of ['pen','dpen','eraser','bucket','text','hl']){
    await a.ev("d.setTool('"+id+"',{noToggle:true});true");
    await tap(tool(id));
    assert.ok(await open(),id+' opened');
    await hover(...await center('.pop-bridge'));
    const control=id==='bucket'?'.bucket-shadow':'.sz-chip:nth-child(4)';
    await tap(control);
    await sleep(380);
    assert.ok(await open(),id+' stays during selection');
    await away();
  }
  await tap(tool('hl'));
  const [x,y]=await center('.sz-range');
  await a.pen('mousePressed',x,y);
  await a.pen('mouseMoved',875,425);
  await sleep(400);
  assert.ok(await open(),'drag retained');
  await a.pen('mouseReleased',875,425);
  await until(async()=>!await open(),'release outside',800);
  await a.mouse('mouseMoved',...await center(tool('pen')),0);
  await until(open,'mouse opens');
  await a.mouse('mouseMoved',870,435,0);
  await until(async()=>!await open(),'mouse closes');
  const pixel=(p,layer,x,y)=>p.ev(`Array.from(document.querySelector('#cv-${layer}').getContext('2d').getImageData(${x},${y},1,1).data)`);
  for(let i=0;i<7;i++){
    await tap(tool('hl'));
    if(!i)await tap('.sz-chip[data-v="36"]');
    await tap('.sz-colors .cbtn:nth-child('+(i+1)+')');
    assert.ok(await open());
    await away();
    const y=188+55*i;
    const before=await pixel(a,'main',430,y);
    await a.pen('mousePressed',275,y);
    for(let x=315;x<740;x+=40)await a.pen('mouseMoved',x,y);
    await until(()=>b.pixel(430,y),'live remote');
    const [live,remote]=await both(p=>pixel(p,'over',430,y));
    assert.ok(Math.abs(live[3]-143)<=1,JSON.stringify(live));
    // Premultiplied alpha can round a colour channel by two on canvas readback.
    assert.equal(remote[3],live[3]);
    assert.ok(remote.every((v,j)=>Math.abs(v-live[j])<=2),JSON.stringify({remote,live}));
    await a.pen('mouseReleased',750,y);
    await until(()=>b.ev('d.items.size==='+String(i+1)),'committed');
    await sleep(110);
    const [after,peer]=await both(p=>pixel(p,'main',430,y));
    assert.ok(after.every((v,j)=>Math.abs(v-peer[j])<=2),JSON.stringify({after,peer}));
    for(let j=0;j<3;j++)assert.ok(Math.abs(after[j]-(live[j]*.56+before[j]*.44))<3,JSON.stringify({live,before,after}));
  }
  await shot('markers',{x:220,y:135,width:590,height:440});
  const original=await pixel(a,'main',430,243);
  await a.ev("d.setTool('eraser');true");
  await tap(tool('eraser'));
  await tap('.sz-mode[data-p="1"]');
  await away();
  await a.pen('mousePressed',615,243);
  await a.pen('mouseMoved',625,243);
  await a.pen('mouseReleased',625,243);
  await sleep(250);
  assert.ok((await pixel(a,'main',620,243))[0]>200,'cut through blue marker');
  const remaining=await pixel(a,'main',430,243);
  assert.ok(remaining.every((v,j)=>Math.abs(v-original[j])<=2),'no second layer of transparency after erasing');
  await a.send('Page.navigate',{url:new URL(url).origin+'/'});
  await until(()=>a.ev('!!document.querySelector(".flight-tools")'),'home');
  await sleep(350);
  assert.ok(await a.ev(`(()=>{const svg=document.querySelector('.flight-tools');const pen=svg.querySelector('[transform="translate(100 16)"] path');return getComputedStyle(pen).stroke===getComputedStyle(svg.querySelector('[transform="translate(16 16)"] path')).stroke && getComputedStyle(svg).pointerEvents==='none'})()`));
  const r=await rect('.flight-tools');
  await shot('home',{x:r.x-15,y:r.y-12,width:r.width+30,height:r.height+24});
  assert.deepEqual(errors,[]);
  console.log('PASS',side,extraMenus,'pen menus, slider, mouse, live and saved marker in both browsers, partial erase, home');
} finally { await shutdown() }
