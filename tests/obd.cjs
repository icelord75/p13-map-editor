const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {downloaded}=require("./download.cjs");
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
  assert.equal(files.length,12);
  for(const name of files){
   await p.setInputFiles("#fileIn",path.join(dir,name));
   await p.waitForFunction(n=>S.name===n,name);
   const summary=await p.evaluate(()=>{
     const b=S.cur,check=(ok,msg)=>{if(!ok)throw Error(S.name+" "+msg)};
     const s=carStart(88),u={gear:"N",gas:0,brake:0,clutch:0,steer:0,ac:false,lights:false,heat:false,eld:true,original:b};
     const steps=n=>{for(let i=0;i<n;i++)carStep(b,s,u)};
     s.mode="run";s.rpm=850;
     steps(300);
     const idle=[s.rpm,s.map,s.airMg,s.afr,s.pw[0],s.trim,s.lt,s.closedLoop,s.advance,s.switches];
     if(b[0x5240]!==0){
       check(idle[7]&&idle[5]!==32768,"O2 short term at step 300");
       const follow=structuredClone(s);
       for(let i=0;i<900;i++)carStep(b,follow,u);
       check(follow.closedLoop&&follow.lt!==32768&&follow.switches>0,"O2 learned after crossings");
     }
     const row=benchCsvRow(s,u,0,0);
     const frame=benchParseCsv(liveHeader+"\n"+row)[0];
     check((frame.p[36]*256+frame.p[37])===s.ram[0x382],"word");
     check(s.pw.every((v,i)=>v===s.ram[0x384+2*i]&&v>0),"channels");
     check(s.ram[0x282]>=s.ram[0x2b6]&&s.ram[0x2b8]>=s.ram[0x282],"angle");
     check(s.map<70&&s.map>5&&Number.isFinite(s.afr),"manifold");
     u.gas=1;steps(20);check(s.map>75&&!s.closedLoop,"open throttle");
     s.rpm=8050;steps(1);
     if(b[0x2ec1]===0xa3)check(s.cut&&s.pw.every(v=>!v)&&s.ram[0x382]===0,"limiter");
     else check(s.limitUnknown,"unsupported path");
     s.rpm=4000;steps(1);check(!s.cut,"resume");
     u.gas=0;u.gear="2";s.v=70;s.rpm=5100;let decel=false;
     for(let i=0;i<35;i++){steps(1);decel||=s.coast}
     u.mapOverride=8;s.v=70;s.rpm=5100;steps(6);
     check(s.coast&&s.ram[0x382]===0,"override MAP");
     u.mapOverride=230;steps(1);check(!s.coast,"override release");
     delete u.mapOverride;
     const m={...s.readings,rpm:150,throttle:0,ect:30,vss:65},sample=v=>{
       s.rpm=2700;s.readings.map=v;s.high=false;s.load=v;s.oldTps=0;s.accel=0;
       benchCycle(b,s,u,m);
     };
     sample(255);const gate=s.decelGate;
     sample(gate+1);check(!s.cut,"MAP +1");
     for(let k=0;k<3;k++)sample(gate);
     check(s.cut&&s.coast&&s.pw.every(v=>v===0),"coast at threshold");
     sample(240);check(!s.coast&&s.pw.some(Boolean),"coast return");
     if(b[0x5240]===0)check(!idle[7],"open loop");

     return [S.name,...idle,decel];
   });
   console.log(summary.join(","));
  }
  await p.setInputFiles("#fileIn",path.join(dir,"P13.bin"));
  await p.waitForFunction(()=>S.name==="P13.bin");
  await p.click("#bench");await p.click("#obdRec");await p.click("#keyOn");await p.click("#crank");
  await p.waitForFunction(()=>document.querySelector("#carStatus").textContent.includes("работает"));
  await p.click("#obdRec");
  const [dl]=await Promise.all([p.waitForEvent("download"),p.click("#obdSave")]);
  const csv=(await downloaded(p,dl)).toString("utf8");
  assert(csv.startsWith("t_s,time,rpm [об/мин],inj [мс ≈]"));
  assert(csv.split("\n")[0].endsWith("p3B"));
  const upload=async text=>p.setInputFiles("#obdFile",{name:"obd1.csv",mimeType:"text/csv",buffer:Buffer.from(text)});
  const fixture=fs.readFileSync(path.join(__dirname,"fixtures/obd1mon-live.csv"),"utf8");
  assert.equal(csv.split("\n")[0],fixture.split("\n")[0]);
  await upload(fixture);
  await p.waitForSelector("#obdExit:visible");
  assert.equal(await p.locator('[data-val=rpm]').textContent(),"1000");
  assert.match(await p.locator("#combustion").textContent(),/35.98/);
  await p.fill("#obdSeek","1");
  assert.equal(await p.locator('[data-val=speed]').textContent(),"60");
  await p.click("#obdExit");
  await upload(csv);
  await p.waitForSelector("#obdExit:visible");
  await p.click("#freeze");
  await p.waitForFunction(()=>document.querySelector("#obdSeek").value===document.querySelector("#obdSeek").max);
  await p.click("#obdExit");
  await upload("t_s,p00,p01,p02,p10,p12,p14\n0,255,255,0,40,148,26\n.25,7,83,52,34,97,122");
  await p.waitForSelector("#obdExit:visible");
  await p.fill("#obdSeek","1");
  assert.equal(await p.locator('[data-val=speed]').textContent(),"52");
  await upload("x,y\n1,2");
  await p.waitForFunction(()=>document.querySelector("#obdMessage").textContent.includes("Нужен"));
  assert.deepEqual(errors,[]);console.log("PASS OBD1MON");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
