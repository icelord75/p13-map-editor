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
   await p.evaluate(()=>{
     const s=carStart(),u={gear:"N",gas:0,brake:0,clutch:0,steer:0,lights:false,heat:false,ac:false,eld:true};
     const steps=n=>{while(n--)carStep(S.cur,s,u)};
     const check=(ok,t)=>{if(!ok)throw Error(S.name+" "+t+JSON.stringify([s.rpm,s.v,s.mode]))};
     s.mode="crank";steps(120);check(s.mode==="run"&&s.rpm>500,"start");
     u.ac=u.lights=u.heat=true;u.steer=1;steps(10);check(s.ac&&s.ram[0x24a]&&s.ram[0x284],"loads");
     u.gear="D";u.gas=.72;steps(140);check(s.v>30&&s.gear!=="D1","drive");
     u.gas=0;u.brake=1;steps(220);check(!s.v&&s.mode==="run","brake");
     u.gear="1";steps(50);check(s.mode==="key","stall");
     u.gear="N";u.brake=0;s.mode="crank";steps(60);
     u.gear="1";u.clutch=1;u.gas=.4;steps(12);
     for(let i=1;i<=20;i++){u.clutch=1-i/20;steps(1)}
     steps(28);check(s.mode==="run"&&s.v>10,"manual");
     u.clutch=1;u.gear="2";steps(2);u.clutch=0;steps(20);
     check(s.mode==="run"&&s.gear==="2","second");
     const b=S.cur,variant=dtcVariants(b).find(v=>dtcBoard(b,v).vtec);
     check(benchKnown(b),"signature");
     const scratch=b.slice();scratch[0x35b6]^=1;
     check(!benchKnown(scratch),"unknown VTEC");
     const z=carStart(88),drive={...u,variant,gear:"3",gas:1,original:b};
     Object.assign(z,{mode:"run",v:120,rpm:6000,map:100,ticks:100});
     carStep(b,z,drive);
     check(z.sol&&z.high&&z.icv&&z.iab&&z.factor===1,"HIGH");
     check(!(z.ram[0x225]&48),"inverted intake");
     const w=carStart(88);
     Object.assign(w,{mode:"run",v:120,rpm:6000,map:100,ticks:100});
     const mod=b.slice();mod.fill(20,0x6172,0x6172+200);
     carStep(mod,w,drive);
     check(w.factor<1&&w.rpm<z.rpm&&Math.abs(w.ve-20)<1e-6,"map sensitivity");
     const map=carMap(b,1875000/rd(b,0x600a,2),0,false,b[0x6053]);
     check(Math.abs(map.ve-b[0x60aa+53])<1e-6,"axis node");
     const gate={...ALT_DEFAULT,vss:100,throttle:255};
     for(const [id,hi,lo] of [["iab",0x1b9b,0x1b96],["icv",0x1ba8,0x1ba3]]){
       z[id]=false;
       for(const [rpm,on] of [[b[hi]-1,false],[b[hi],true],[b[lo],true],[b[lo]-1,false]]){
         benchFlow(b,z,drive,{...gate,rpm});check(z[id]===on,id+" latch");
       }
     }
     z.diag=dtcStart(b);
     for(let i=0;i<90;i++)benchFlow(b,z,{...drive,faults:[1]},{...gate,rpm:225});
     check(z.diag.now.includes(3)&&!z.sol&&z.load===dtcCurve(b,0x5736,255)&&z.ignLoad===249,"MAP failure "+[z.load,z.ignLoad]+" ");
     const y=structuredClone(z);for(let i=0;i<3;i++)carStep(b,y,{...drive,gas:.3,faults:[1]});
     check(y.diag.now.includes(3)&&y.trim===rd(b,0x3094,2)&&!y.closedLoop,"code 3: fixed trim, "+[y.trim,y.closedLoop]);
     check(z.diag.cel===!!(celMask(b)&4),"CEL mask");
     z.diag=dtcStart(b);z.diag.now.push(22);
     benchFlow(b,z,drive,{...gate,rpm:225});
     check(z.high&&!z.sol,"code 22");
     check(S.cur.every((v,i)=>v===S.orig[i]),"ROM");
   });
  }
  await p.setViewportSize({width:1360,height:1470});
  await p.click("#bench");await p.click("#keyOn");await p.click("#crank");
  await p.waitForFunction(()=>document.querySelector("#carStatus").textContent.includes("работает"));
  await p.click("#warm");await p.check('.prelude [name=lights]');
  await p.click('[data-gear=D]');await p.keyboard.down("w");
  await p.waitForFunction(()=>+document.querySelector('[data-val=speed]').textContent>30);
  await p.keyboard.up("w");await p.click("#freeze");

  await p.selectOption("#benchPick","ign");
  assert.match(await p.locator("#benchCell").innerText(),/63F8/);
  await p.click('[data-gear="2"]');
  await p.locator('.prelude [name="gas"]').fill("100");
  await p.click("#freeze");
  await p.waitForFunction(()=>document.querySelector("#benchCell").textContent.includes("659C"),null,{timeout:10000});
  await p.click("#freeze");
  await p.locator(".prelude").screenshot({path:"/tmp/p13-live.png"});
  await p.click("#benchErrors summary");
  await p.check('[data-fault="1"]');
  await p.click("#freeze");
  await p.waitForFunction(()=>document.querySelector("#benchCodes").textContent.includes("Коды · 3"));
  await p.click("#clearBench");
  assert.match(await p.locator("#benchCodes").innerText(),/нет/);
  await p.setViewportSize({width:390,height:844});
  await p.locator("details:has(#driveMT) > summary").click();
  await p.selectOption("#driveMT","M2S4");
  await p.selectOption("#driveAT","MP1A22");
  await p.selectOption("#driveTyre",".3073");
  await p.waitForFunction(()=>document.querySelector("#driveStats").textContent.includes("1.857"));
  assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2}));
  await p.click("#restart");await p.keyboard.press("Escape");
  await p.waitForFunction(()=>!document.querySelector("#romTools section").stopBench);
  assert.deepEqual(errors,[]);console.log("PASS Prelude",files.length);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
