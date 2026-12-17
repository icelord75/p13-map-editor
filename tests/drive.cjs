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
  await p.setInputFiles("#fileIn",path.join(testRomDir,"P13.bin"));
  await p.waitForFunction(()=>S.name==="P13.bin");
  const report=await p.evaluate(()=>{
    const out=[],check=(ok,msg)=>{if(!ok)throw Error(msg)};
    for(const key of Object.keys(transmissions)){
      const at=key.startsWith("MP"),s={v:100},u={mtBox:key,atBox:key,gear:at?"D":"5",gas:.1,brake:0};
      driveSelection(s,u);
      const rpm=s.ratio*100/3.6*30/Math.PI/.30325;
      out.push([key,s.gear,Math.round(rpm)]);
      if(at){
        check(s.gear==="D4"&&s.locked,JSON.stringify(s));
        u.gas=1;driveSelection(s,u);
        check(s.kick&&!s.locked&&s.gear==="D3","kick");
      }
      u.gear="R";u.autoRange=at;driveSelection(s,u);check(s.ratio<0&&s.box===key,"reverse");
    }
    for(const gear of ["D","5"]){
      const s=Object.assign(carStart(88),{mode:"run",rpm:gear==="D"?850:3600,v:gear==="D"?0:120});
      const u={gear,gas:1,brake:0,clutch:0,steer:0,eld:true,original:S.cur};
      let peak=0,gears=new Set(),cuts=new Set();
      for(let i=0;i<6000;i++){
        carStep(S.cur,s,u);peak=Math.max(peak,s.v);gears.add(s.gear);
        if(s.cut)cuts.add(s.cutReason);
      }
      out.push([[...gears],peak,s.rpm,s.sync,[...cuts]]);
    }
    return out;
  });
  console.log(report);
  assert.deepEqual(report.slice(0,5).map(row=>row[2]),[3246,3030,2505,2905,2650]);
  assert.deepEqual(report[5][0],["D1","D2","D3","D4"]);
  for(const [,peak,,,cuts] of report.slice(5)){assert(peak>179&&peak<181);assert.deepEqual(cuts,["скорость"])}
  assert(Math.abs(report[6][2]-report[6][3])<1);
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
