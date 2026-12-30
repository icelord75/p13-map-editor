const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  p.setDefaultTimeout(4000);
  const dir=testRomDir,files=fs.readdirSync(dir).filter(n=>/13.*\.bin$/i.test(n));
  assert.equal(files.length,14);
  let hook=0;
  for(const name of files){
   await p.setInputFiles("#fileIn",path.join(dir,name));
   await p.waitForFunction(n=>S.name===n,name);
   hook+=await p.evaluate(()=>{
    const b=S.cur,check=(ok,m)=>{if(!ok)throw Error(S.name+" "+m)};
    check(cylKnown(b),"signature");
    const cycle=x=>cylCycle(b,{...CYL_DEFAULT,...x}),values=[1100,2200,3300,4400];
    for(let phase=0;phase<12;phase++){
     const r=cycle({phase,values});
     check(r.filter(t=>t.mask).length===4,"count "+phase);
     for(let ch=0;ch<4;ch++){
      const i=(phase+16+ch*6)%24,t=r[i];
      check(t.mask===1<<ch&&t.writes.length===1&&t.writes[0].value===values[ch]&&t.writes[0].ch===ch,"offset "+phase+" "+ch);
      check(t.trace.includes(0x70f4)===(b[0x522]===3),"feedback");
     }
    }
    const a=cycle({phase:8,cut:true,resume:500});
    check(!a.some(t=>t.writes.length),"cut");
    const r=cycle({phase:8,tcs:true,skip:128,event:0});
    check(r[0].skipped&&r[0].event===7&&!r[0].writes.length&&r[6].event===6,"TCS");
    const res=cycle({phase:8,resume:500,at:1});
    check(!res[1].writes.length&&res[6].writes.filter(w=>w.pc===0x5a8).length===3,"resume waits");
    const add=cycle({phase:8,async:900,at:1});
    check(add[1].writes.length===2&&add[1].writes.every(w=>w.pc===0x466d),"async pair");
    const jump=cycle({phase:0,oldPhase:11,change:2});
    check(jump[2].mask===3&&jump[2].writes.map(w=>w.ch).join()==="0,1","double");
    check(cycle({phase:8,at:1,async:700})[1].writes.length===1,"do not shorten");
    check(cycle({phase:8,at:1,async:800})[1].writes.length===2,"equal refresh");
    check(cycle({phase:8,at:1,async:900,cut:true})[1].writes.length===2,"separate async");
    const tip=x=>cycle({phase:8,auto:true,at:1,delta:1200,rpmB:159,baro:249,dead:139,...x});
    check(tip({delta:1024})[1].pulse===0&&tip({delta:1025})[1].pulse===519,"threshold");
    check(tip({rpmB:160})[1].pulse===0&&tip({blocked:true})[1].pulse===0&&tip({tcs:true})[1].pulse===0,"inhibit");
    const pair=tip({split:true}),one=tip({});
    check(pair[1].pulse===0&&pair[2].pulse===553&&pair[3].pulse===0,"two samples");
    check(one[1].pulse===553&&one[2].pulse===553&&one[2].writes.length===0,"duplicate guard");
    check(tip({delta:65535})[1].pulse===1588,"cap");
    check(cycle({phase:8,tcs:true,missed:8,values:[65000,1,2,3]})[0].writes[0].value===65535,"saturation");
    const entry=cycle({phase:8,entry:true});
    check(!entry[3].sync&&entry[4].sync,"sync");
    const calc=x=>cylPhase(b,{...CYL_DEFAULT,ect:80,vac:47,common:0,...x});
    check(calc({}).addr===0x51a8&&calc({vac:48}).addr===0x51a7,"vac low");
    check(calc({vac:156}).addr===0x51a7&&calc({vac:157}).addr===0x51a6,"vac high");
    check(calc({vac:149,high:true}).addr===0x51a6&&calc({vac:41,mid:true}).addr===0x51a7,"hysteresis");
    check(calc({ect:165}).addr===0x51a5&&calc({ect:39}).addr===0x51ab,"ECT");
    check(calc({common:12000,tooth:1000}).phase===0&&calc({tooth:0}).phase===0,"DIV");
    // 3430 and 3435 jump to 349F past the shift of 3484: the base goes to 019B as it is.
    const shifted={common:2000,tooth:1000};
    check(calc({fault:true,...shifted}).phase===b[0x3439]-2&&!calc({fault:true}).direct,"fault base is shifted");
    check(calc({tcs:true,...shifted}).phase===b[0x3434]&&calc({tcs:true,tooth:0}).phase===b[0x3434]&&calc({tcs:true}).direct,"TCS base without the shift");
    check(calc({special:true,tcs:true,...shifted}).phase===b[0x342f]&&calc({special:true}).source===0x342f,"114.7 base without the shift");
    const copy=b.slice();copy[0x37e]^=1;check(!cylKnown(copy),"bad code");
    copy.set(b);copy[0x51a8]=3;check(cylPhase(copy,{...CYL_DEFAULT,ect:80,vac:47,common:0}).phase===3,"live ROM");
    showTools("Цилиндры");return +(b[0x522]===3);
   });
   for(const width of [390,1440]){
    await p.setViewportSize({width,height:820});
    await p.click("#romTools [data-demo=change]");
    assert.match(await p.locator("#cylDetail").innerText(),/12C = 0x03/);
    await p.click("#romTools [data-demo=tip]");
    assert.match(await p.locator("#cylDetail").innerText(),/Остаток 800 больше новой команды 553/);
    await p.click("#romTools [data-demo=steady]");
    await p.selectOption("#cylPhase","8");
    assert.equal(await p.locator("#cylChart button").count(),24);
    await p.click("#cylNext");
    assert.match(await p.locator("#cylDetail").innerText(),/CKP 1\b/);
    await p.click("#cylChart button[data-i='6']");
    assert.match(await p.locator("#cylDetail").innerText(),/004E/);
    await p.fill("#cylTooth","-1");
    assert.match(await p.locator("#cylChart").innerText(),/Проверьте/);
    await p.fill("#cylTooth","1000");
    await p.click("#cylChart button[data-i='0']");
    assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2&&S.cur.every((v,i)=>S.orig[i]===v)}));
   }
   await p.evaluate(()=>showTools("Впрыск"));
   await p.fill('#romTools [name=ch0]',"500");
   await p.click("#romTools .calcOut button");
   assert.equal(await p.inputValue("#cylV0"),"739");
   assert.equal(await p.inputValue("#cylCommon"),"739");
   await p.evaluate(()=>document.querySelector("#romTools").close());
  }
  assert.equal(hook,6);assert.deepEqual(errors,[]);console.log("PASS 14 ROMs, 168 cycles, 6 feedback branches");  // 0x522 = 3: J51-E6, ORG50751, SKU85005, _xs, Q00, G00
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
