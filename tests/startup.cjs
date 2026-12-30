// NODE_PATH=... CHROMIUM=... node tests/startup.cjs ../ROM
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {chromium}=require("playwright-core");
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
  for(const name of files){
   await p.setInputFiles("#fileIn",path.join(dir,name));
   await p.waitForFunction(n=>S.name===n,name);
   await p.evaluate(()=>{
    const b=S.cur,check=(ok,label)=>{if(!ok)throw Error(S.name+" "+label)};
    const run=(x={},buf=b)=>bootRun(buf,{period:12544,prev:true,count:4,ect:225,baro:245,batt:125,acc:0,...x});
    const us=/ORG50751|SKU85005|_xs|P13-Q00|P13-G00/i.test(S.name);  // Q00, G00: HondaOLD archive, USDM start-up enrichment
    check(bootKnown(b),"signature");
    check(run().pulse===(us?14266:13587)+221,"cold");
    check(run({ect:40}).pulse===2175+221,"hot");
    check(run({period:4687}).pulse===null&&run({period:4688}).active,"exit");
    check(!run({prev:false,starter:true,period:7500}).active&&run({prev:false,starter:true,period:7501}).active,"entry");
    check(!run({prev:false}).active&&run({prev:false,stopped:true}).active,"no starter");
    check(run({period:4687,reset:true}).reset===false,"clear capture");
    check(run({ect:233}).direct&&!run({ect:234}).direct,"ECT boundary");
    check(!run({count:3}).direct&&run({count:4}).next===3,"counter");
    const q=run({reset:true,acc:7,ect:245,count:1});
    check(q.next===3&&q.direct&&q.pulse===Math.floor(((us?26250:19548)+7)/4)+221,"quarter");
    check(run({reset:true,count:0}).next===0,"zero");
    check(run({acc:65535}).pulse===65535&&run({acc:65535,reset:true}).pulse===16383+221,"saturate");
    for(let flags=0;flags<32;flags++){
     const r=run({flags});
     check(r.direct===(!(flags&16)&&!((flags&3)&&(flags&12))),"gate "+flags);
     check(r.writes.filter(a=>a>=0x382).length===5,"RAM");
    }
    for(const ect of [0,40,110,186,225,245,255])for(const period of [5000,7500,12544,65535]){
     const r=run({ect,period,acc:3});
     check(r.pulse===Math.min(65535,Math.floor(r.base*r.kp*r.kb/16384)+3+221),"product");
    }
    const hot={iat:39,ect:20,enrich:true,timer:12};
    check(run(hot).fan===!us&&run(hot).timer===(us?0:30),"hot reload");
    check(!run({...hot,iat:40}).fan&&!run({...hot,ect:21}).fan,"hot threshold");
    check(run({...hot,dtc:true}).timer===0,"hot cancel");
    check(run({...hot,enrich:false}).timer===12&&run({...hot,enrich:false}).fan,"timer hold");
    check(!run({stopped:true}).pump&&run({stopped:true,prime:1}).pump&&run({stopped:true,starter:true}).pump&&run().pump,"pump");
    for(const [left,raw] of [[0,225],[19,225],[20,207],[40,160],[60,109],[80,40],[99,40]]){
     const r=run({sensor:2,left});
     check(r.ect===raw&&r.pulse===run({ect:raw}).pulse,"failsafe "+left);
    }
    check(run({sensor:1}).ect===98&&run({sensor:2,period:4687}).ect===98,"substitute");
    check(run({sensor:2,stopped:true,left:0}).ect===40,"reload");
    const copy=b.slice();copy[0x2a73]^=1;check(!bootKnown(copy),"bad opcode");
    copy.set(b);copy[0x537a]=copy[0x537d];check(!bootKnown(copy),"bad axis");
    copy.set(b);copy[0x5381]++;check(run({},copy).pulse===run().pulse+1,"live edit");
    check(!dtcCranking(b,{rpm:300,cranking:1})&&dtcCranking(b,{rpm:300,cranking:2}),"hysteresis");
    check(!dtcCranking(b,{rpm:200,cranking:3})&&dtcCranking(b,{rpm:800,cranking:4}),"stop");
    showTools("Пуск");
   });
   for(const width of [390,1440]){
    await p.setViewportSize({width,height:820});
    await p.fill("#bootEct","234");
    assert.match(await p.locator("#bootResult").innerText(),/234/);
    await p.fill("#bootEct","256");
    assert.match(await p.locator("#bootResult").innerText(),/Проверьте/);
    await p.fill("#bootEct","225");
    const details=p.locator("#romTools summary").filter({hasText:"Отказ датчика температуры"});
    await details.click();
    await p.selectOption("#romTools [name=sensor]","2");
    assert.match(await p.locator("#bootResult").innerText(),/подстановка 40/);
    await p.selectOption("#romTools [name=sensor]","0");
    await details.click();
    await p.click("#bootStep");
    assert.match(await p.locator("#bootLog").innerText(),/4 → 3/);
    await p.click("#bootRestart");
    assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2&&S.cur.every((v,i)=>S.orig[i]===v)}));
   }
   await p.evaluate(()=>document.querySelector("#romTools").close());
  }
  assert.deepEqual(errors,[]);console.log("PASS startup",files.length,"P13");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
