// NODE_PATH=... CHROMIUM=... node tests/dtc.cjs ../ROM
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {chromium}=require("playwright-core");
const dir=testRomDir;
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const page=await browser.newPage({locale:"ru-RU"}),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route(/^https?:/,r=>r.abort());
  await page.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  page.setDefaultTimeout(4000);
  const files=fs.readdirSync(dir).filter(n=>/13.*\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  const tested=new Set();
  for(const name of files){
   await page.setInputFiles("#fileIn",path.join(dir,name));
   await page.waitForFunction(n=>S.name===n,name);
   await page.click("#faults");
   await page.locator("#romTools .dtc").waitFor();
   const covered=await page.evaluate(()=>{
    const b=S.cur,v=dtcVariants(b)[0],x={...DTC_DEFAULTS,v},cfg=dtcBoard(b,v);
    function check(ok,msg){if(!ok)throw Error(S.name+" / "+msg)}
    const run=(ids,n,env=x,buf=b)=>{
     const s=dtcStart(buf);
     for(let i=0;i<=n;i++)dtcStep(buf,s,ids,env,i?1:0);
     return s;
    };
    check(run([2],19).pending===2,"first pass");
    const s=run([2],20);
    check(s.now.includes(6)&&s.frame.code===6&&s.cel,"ECT");
    dtcStep(b,s,[],x,1);
    check(s.now.includes(6)&&s.saved.includes(6),"stored");
    const short=run([1],16);
    dtcStep(b,short,[],x,1);
    check(!short.pending&&!short.slot&&!short.now.length,"transient");
    const q=run([1,3],45);
    check(q.now.join()==="3,7"&&q.frame.code===3,"queue");
    check(dtcEffects(b,q,[1,3],x).join().includes("181"),"TPS fallback");
    const alt=new Uint8Array(b);alt[0x5750]=2;alt[0x1e6d]&=~32;
    const r=run([2],7,x,alt);
    check(r.now.includes(6)&&!r.cel,"edited delay/cel");
    alt[0x1d32]^=1;check(!dtcSupported(alt),"modified code");
    const fast=run([33],50);
    check(!fast.now.length&&fast.pending===33,"individual pending");
    dtcStep(b,fast,[33],x,0);
    check(fast.now.includes(4),"individual confirmation");
    const k=run([20],20);
    if(cfg.knock){
     check(k.now.includes(24)&&!k.frame,"24 skips frame");
     for(let i=0;i<22;i++)dtcStep(b,k,[2],x,1);
     check(k.frame.code===6,"frame after 24");
    }
    check(!run([48],1,{...x,map:0}).pending&&dtcBlock(b,dtcStart(b),48,{...x,map:0},[48]),"load gate");
    check(dtcBlock(b,dtcStart(b),27,{...x,ect:-20},[27]),"heater gate");
    // 11C3 stores request 17, the JLT at 11CE then clears request 18: both selected, only 17 counts.
    if(cfg.vtec&&b[0x11C6]!==3){
     check(!dtcBlock(b,dtcStart(b),18,x,[18])&&!dtcBlock(b,dtcStart(b),17,x,[17,18]),"17 and 18 alone");
     check(dtcBlock(b,dtcStart(b),18,x,[17,18]),"request 17 clears request 18");
     const both=run([17,18],60);
     check(both.now.includes(dtcCode(b,17))&&!both.now.includes(dtcCode(b,18)),"only the code of request 17");
    }
    check(dtcEffects(b,s,[],x).join().includes(/J51-E6|ORG50751|SKU85005|P13_xs|P13-Q00|P13-G00/.test(S.name)?"1.020":"1.050"),"fixed O2 correction");
    const eacv=run([12,3],72);
    check(dtcEffects(b,eacv,[12,3],x).join().includes(b[0x2E4E]===3?"обойдена":"2000"),"EACV and TPS");
    const f=run([48],0);
    dtcStep(b,f,[48],x,0,2995);
    check(f.pending===48,"43 first");
    dtcStep(b,f,[48],x,0,5);
    check(cfg.special43?f.special:f.now.includes(29)&&f.frame.code===43,"43 variant");
    const grouped=run([2],20,{...x,rpm:200});
    check(dtcEffects(b,grouped,[2],{...x,rpm:200}).join().includes("109"),"ECT cranking");
    check(dtcEffects(b,grouped,[2],x).join().includes("98"),"ECT running");
    const second=run([41],1,{...x,secondary:0});
    check(second.counter[41]===25,"secondary masked");
    const recover=run([41],25);
    check(recover.pending===41,"recovery pending");
    for(let j=0;j<75;j++)dtcStep(b,recover,[],x,1);
    check(!recover.pending&&recover.counter[41]===6,"recovery");
    const first=run([2],12);dtcStep(b,first,[1,2],x,1);
    check(first.slot===2&&first.left===2,"no preemption");
    const gates=run([26],12,x);
    check(gates.now.includes(26)===cfg.tcs,"TCS board");
    if(dtcVariants(b).includes(6)&&dtcBoard(b,6).tcs){
      const six={...x,v:6,tag:1},t=run([25,26],12,six);
      check(t.frame.firstByte===164&&!t.now.includes(25)&&!t.cel,"TCS priority, tag and mask");
      check(!run([25],15,{...six,batt:9}).now.length,"TCS voltage");
    }
    check(!S.undo.length&&S.cur.every((v,i)=>v===S.orig[i]),"ROM changed");
    const covered=[];
    for(const v of dtcVariants(b)){
     const env={...x,v,at:1,batt:13};
     for(const id of Object.keys(DTC_SOURCE).map(Number)){
      const trial=dtcStart(b);
      if(dtcBlock(b,trial,id,env,[id]))continue;
      for(let n=0;n<100&&!trial.now.length&&!trial.special;n++){
       dtcStep(b,trial,[id],env,id<=27&&n?1:0,id===48?1:0);
       if(id===48&&n===0)dtcStep(b,trial,[id],env,0,2994);
      }
      const c=dtcCode(b,id);
      check(id===48&&dtcBoard(b,v).special43?trial.special:trial.now[0]===c,"source "+id);
      check(trial.cel===!!(trial.now.length&&(celMask(b)>>>(c-1)&1)),"lamp "+id);
      if(trial.now.length&&c!==24)check(trial.frame.code===dtcNumber(c),"frame "+id);
      check(!dtcEffects(b,trial,[id],env).join().match(/undefined|NaN/),"effect "+id);
      covered.push(id);
     }
    }
    return covered;
   });
   for(const i of covered)tested.add(i);
   await page.keyboard.press("Escape");
  }
  await page.setInputFiles("#fileIn",path.join(dir,"P13.bin"));
  await page.waitForFunction(()=>S.name==="P13.bin");
  const d=page.locator("#romTools"),act=a=>d.locator('[data-act="'+a+'"]').click();
  const snap=()=>d.locator(".dtcFrame").innerText();
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900});
   await page.click("#passport");
   await d.getByRole("button",{name:"Неисправности",exact:true}).click();
   for(let i=0;i<3;i++)await act("next");
   assert.match(await snap(),/Код 6 .*0x06/);
   await d.locator('[name=rpm]').fill("4100");
   assert.match(await snap(),/2500 об/);
   await d.locator('[data-pick=""]').click();await act("key");
   assert.deepEqual(await d.locator(".dtcStats strong").allTextContents(),["Не горит","—","6"]);
   await act("clear");assert.match(await snap(),/Пока нет/);
   await d.locator('[data-pick="1,3"]').click();
   for(let j=0;j<6;j++)await act("next");
   assert.match(await d.locator(".dtcResult").innerText(),/181/);
   assert.match(await snap(),/Код 3 /);
   await d.locator(".dtcList summary").click();
   assert(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"overflow "+width);
   await d.locator('[name=rpm]').fill("");
   assert(await d.locator('[data-act=next]').isDisabled());
   await act("reset");await d.locator('[data-pick="48"]').click();
   await act("next");await act("next");
   assert.match(await d.locator(".dtcResult").innerText(),/0xA0.0/);
   await d.getByRole("button",{name:"Впрыск",exact:true}).click();
   await d.locator('[name=pulse]').fill("310");
   await page.keyboard.press("Escape");
   assert(await page.evaluate(()=>!S.undo.length&&S.cur.every((v,i)=>v===S.orig[i])));
  }
  assert.equal(tested.size,33);
  assert.deepEqual(errors,[]);
  console.log("PASS DTC",files.length,"P13 ROMs");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
