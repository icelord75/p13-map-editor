const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require("playwright-core");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  p.setDefaultTimeout(4500);
  const dir=testRomDir,files=fs.readdirSync(dir).filter(n=>/13.*\.bin$/i.test(n));
  assert.equal(files.length,14);
  for(const name of files){
   await p.setInputFiles("#fileIn",path.join(dir,name));
   await p.waitForFunction(n=>S.name===n,name);
   // P13-G00 (HondaOLD archive): its code differs at 0x145B and 0x3C18-0x3C60, inside the hashed spans; the model must refuse it
   if(name==="P13-G00.bin"){assert.equal(await p.evaluate(()=>altKnown(S.cur)),false,name);continue;}
   await p.evaluate(()=>{
    const b=S.cur,check=(v,s)=>{if(!v)throw Error(S.name+" "+s)};
    check(altKnown(b),"signature");
    const run=(x={},s=altStart(),clock=0)=>altRun(b,s,{...ALT_DEFAULT,...x},clock);
    for(let eld=0;eld<256;eld++){
     const t=run({eld}),bad=eld<14||eld>220;
     check(t.request===bad&&t.m[0xdd]===(bad?160:eld),"ELD "+eld);
     for(const prev of [0,1]){
      const s=altStart();s[0x234]=prev<<7;s[0xdd]=eld;
      const y=run({eld,batt:94},s);
      check(!y.request&&!!(y.m[0x234]&128)===(eld<(prev?112:96)),"latch "+eld);
     }
    }
    const cold=run({eld:20}),idle=run({eld:20},cold.m);
    check(cold.m[0x26a]===0&&idle.m[0x26a]===512&&idle.m[0x286]===2373,"idle delay");
    check(run({eld:112},idle.m).m[0x26a]===512,"old DD");
    check(run({eld:112},run({eld:112},idle.m).m).m[0x26a]===0,"release");
    for(const x of [{enabled:false},{code20:true},{service:true},{stopped:true},{fault:true}]){
     const t=run(x);check((t.m[0x225]&12)===8&&t.bus===4,"bypass");
    }
    check(run({code20:true}).m[0xdd]===37&&!run({code20:true}).request,"confirmed");
    const low=run();check(!(low.m[0x225]&8)&&!(low.m[0x235]&2),"warm");
    let s=run({ac:true},low.m).m;check(s[0x2ea]===3&&!(s[0x225]&8),"wait");
    for(let i=1;i<=9;i++){
      s=run({ac:true},s,1).m;
      check(!!(s[0x225]&8)===(i>=Math.max(3,b[0x3c18]-3)),"AC "+i);
    }
    check(run({eld:104}).m[0x298]===0&&run({eld:103}).m[0x298]===b[0x3c18]-1,"delta");
    check(run({eld:103}).bonus===rd(b,0x3c5f,2),"kick");
    const brake={cut:true,vss:50,rpm:120};
    let y=run(brake);
    for(let i=1;i<=3;i++)y=run(brake,y.m,1);
    check(y.m[0x225]&4,"coast");
    for(let i=1;i<=3;i++){y=run({},y.m,1);check(!!(y.m[0x225]&4)===(i<3),"hold "+i)}
    const copy=b.slice();copy[0x1c18]^=1;check(!altKnown(copy),"unknown");
    for(const a of [0xfc8,0x1b4d,0x3c90,0x4f64,0x4068,0x41aa,0x568e]){
      const bad=b.slice();bad[a]^=1;check(!altKnown(bad),"load signature "+a);
    }
    showTools("Холостой ход");
   });
   await p.getByText("Проверить ХХ с кондиционером",{exact:false}).click();
   for(const width of [390,1440]){
    await p.setViewportSize({width,height:820});
    await p.click("#romTools [data-alt=load]");
    await p.click("#altStep");
    assert.match(await p.locator("#altLog").innerText(),/40/);
    await p.fill("#altStrap","32");
    await p.click("#altReset");
    await p.check('#romTools input[name="ac"]');
    await p.check('#romTools input[name="ps"]');
    await p.click("#altStep");
    assert.match(await p.locator("#altLog").innerText(),/8192/);
    await p.click("#alt20");
    assert.match(await p.locator("#altOut").innerText(),/есть команда/);
    if(!await p.locator("#altThrottle").isVisible())await p.getByText("Условия отключения и входы").click();
    await p.fill("#altThrottle","155");
    await p.click("#altStep");
    assert.match(await p.locator("#altOut").innerText(),/высокий TPS/);
    await p.fill("#altStrap","0");
    await p.fill("#altEld","256");
    assert(await p.isDisabled("#altStep"));
    await p.fill("#altEld","160");
    await p.click("#altReset");
    assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2&&S.cur.every((v,i)=>v===S.orig[i])}));
   }
   await p.evaluate(()=>document.querySelector("#romTools").close());
  }
  assert.deepEqual(errors,[]);console.log("PASS alternator 13 P13, P13-G00 refused");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
