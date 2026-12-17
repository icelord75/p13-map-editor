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
 p.setDefaultTimeout(3000);
 let count=0,changed=0;
 for(const name of fs.readdirSync(testRomDir).filter(n=>/13.*\.bin$/i.test(n))){
  await p.setInputFiles("#fileIn",path.join(testRomDir,name));
  await p.waitForFunction(n=>S.name===n,name);
  changed+=await p.evaluate(()=>{
   const b=S.cur, check=(ok,msg)=>{if(!ok)throw Error(S.name+" "+msg)};
   check(dynKnown(b),"signature");
   const cut=x=>dynRun(b,{period:534,cut:244,resume:250,fault:true,...x});
   const mod=b[0x2ec1]===200;
   check(cut({period:535}).why==="","equal");
   check(cut({prev:true,period:567}).why==="2E98","resume");
   check(cut({period:243}).why==="2E84","priority");
   check(cut({period:244,fault:false}).why==="","rev equal");
   if(mod){
    check(cut({}).stop===0x2ee0,"DD1");
    check(cut({eacv:true}).flag===0,"DD0 fallthrough");
   }else{
    check(cut({}).flag===1&&cut({acc:1}).flag===0,"accel");
    check(cut({acc:1,force:true}).inj===1,"override");
    check(cut({eacv:true}).flag===1,"EACV");
   }
   const speed={period:400,fault:false,enable:true,rpmB:255,vss:200};
   if(b[0x2ea4]<255&&b[0x2eac]<=200){
    check(cut(speed).why==="2EBF"&&cut({...speed,wait:1}).why==="","speed");
    check(cut({...speed,vss:0,hold:1}).why==="2EB1","hold");
   }
   const learn=x=>dynLearn(b,{bank:0x306,ect:20,iat:100,target:36045,n:1,...x});
   check(learn({}).low===13120&&learn({}).hi===32771,"carry");
   check(learn({target:29491}).hi===32764,"borrow");
   check(learn({iat:0}).hi===32768&&learn({ect:46}).low===3277,"gate");
   check(learn({bank:0x302}).k===2560&&learn({bank:0x30a}).k===32,"banks");
   const t=dynTPS(b,{rpmB:150,vss:50,map:80,start:20,end:50,gap:0});
   check(t[0].addr===0x5322&&t[0].acc>0&&t[1].acc===Math.max(0,t[0].acc-147),"TPS");
   check(dynTPS(b,{rpmB:100,vss:0,map:80,start:20,end:50,gap:0,code7:true})[0].acc===0,"DTC7");
   const tap=(start,end,options={})=>dynTPS(b,{rpmB:150,vss:50,map:80,start,end,gap:0,...options});
   const threshold=b[0x29ca];
   check(tap(threshold-1,threshold+4)[0].acc>0&&tap(threshold,threshold+5)[0].acc===0,"old TPS");
   check(tap(20,50,{map:208})[0].acc===0,"MAP");
   check(tap(20,50,{vss:4,after:true})[0].addr===0x5310&&tap(20,50,{vss:4})[0].addr===0x5322,"JBR");
   check(tap(20,50,{vss:5,after:true,mode:true})[0].addr===0x5328,"VSS equal");
   check(tap(20,50,{rpmB:101,mode:true})[0].addr===0x531c,"low curve");
   const pair=tap(20,50,{gap:1}),pause=tap(20,50,{gap:2});
   check(!pair[1].allow&&pair[1].f0===0&&pair[1].acc===pair[0].acc-147,"equal movements");
   check(pause[2].allow&&pause[2].f0===60&&pause[2].acc===pair[0].acc,"pause");
   check(learn({special:true}).checked===32768,"forced memory check");
   check(learn({initial:0x6666,target:0x6666}).reset===(rd(b,0x16ce,2)>0x6666),"market");
   if(mod){
    const altered=b.slice();altered[0x2eac]=180;
    const r=dynRun(altered,{...speed,cut:244,resume:250,vss:185,r5:1,psw5:0});
    check(r.dd===0&&r.trace.includes(0x2ee0)&&r.inj===0,"byte ADDB");
   }
   const zero=(sample,learned,count=300)=>dynZero(b,{sample,learned,count,old:100,candidate:100,left:83});
   check(zero(80,false).write===84&&zero(80,true).write===251,"zero timing");
   check(zero(80,false,83).zero===100&&zero(80,true,250).zero===100,"early zero");
   check(zero(103,true).zero===100&&zero(104,true).zero===104,"candidate tolerance");
   check(zero(120,true).write===null,"upper threshold");
   const fake=b.slice();fake[0x2e84]^=1;check(!dynKnown(fake),"unknown");
   showTools("Динамика");return +mod;
  });
  for(const w of [390,1440]){
   await p.setViewportSize({width:w,height:850});
   assert.match(await p.locator("#dynZeroOut").innerText(),/проверке 84/);
   await p.check("#romTools [name=learned]");
   assert.match(await p.locator("#dynZeroOut").innerText(),/проверке 251/);
   await p.uncheck("#romTools [name=learned]");
   await p.locator("#dynEnd").fill("65");
   assert.match(await p.locator("#dynOut").innerText(),/0x5322/);
   await p.selectOption("#romTools [name=scenario]","2");
   assert.match(await p.locator("#dynOut details").textContent(),/Шаг 3/);
   await p.selectOption("#romTools [name=scenario]","0");
   await p.fill("#dynN","0");
   assert.match(await p.locator("#dynTrim").innerText(),/Проверьте/);
   await p.fill("#dynN","100");
   assert.match(await p.locator("#dynTrim").innerText(),/После ХХ/);
   assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2&&S.cur.every((v,i)=>S.orig[i]===v)}));
  }
  await p.evaluate(()=>document.querySelector("#romTools").close());count++;
 }
 assert.equal(count,12);assert.equal(changed,2);assert.deepEqual(errors,[]);console.log("PASS",count,changed);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
