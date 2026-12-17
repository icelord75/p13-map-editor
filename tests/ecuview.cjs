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
  for(const name of fs.readdirSync(testRomDir).filter(n=>/13.*\.bin$/i.test(n))){
    await p.setInputFiles("#fileIn",path.join(testRomDir,name));
    await p.waitForFunction(n=>S.name===n,name);
    await p.evaluate(()=>{
      const b=S.cur;
      for(let r=0;r<256;r++)for(const bits of [0,16,32,48]){
        const res=intakeRun(b,r,bits|9);
        const expected=9|(r<b[bits&16?0x1b9b:0x1b96]?16:0)|(r<b[bits&32?0x1ba8:0x1ba3]?32:0);
        if(res.port!==expected||res.pc!==0x1baf)throw Error(S.name+" intake "+r);
      }
      const s=Object.assign(carStart(88),{mode:"run",rpm:900});
      const u={gear:"D",gas:.8,brake:0,steer:0,clutch:0,compare:b.slice(),eld:true};
      for(let i=0;i<180;i++){
        carStep(b,s,u);
        if(!s.peer||s.ram===s.peer.ram||s.ram.some((v,k)=>v!==s.peer.ram[k]))throw Error(S.name+" RAM "+i);
      }
      u.compare.fill(42,0x60aa,0x623a);
      carStep(b,s,u);
      if(s.peer.ve!==42||s.ve===42||s.o2!==s.peer.o2||s.peer.readings.rpmNow!==s.readings.rpmNow)throw Error("comparison");
    });
  }
  await p.setInputFiles("#refIn",path.join(testRomDir,"P13.bin"));
  await p.waitForFunction(()=>S.refName==="P13.bin");
  await p.click("#bench");await p.click("#keyOn");await p.click("#crank");
  for(const id of ["ecuWhy","ecuDiff","ecuRam"])await p.click("#"+id+" summary");
  await p.waitForFunction(()=>document.querySelector("#ecuWhy").textContent.includes("1B95"));
  await p.click("#freeze");
  await p.click("#okiPaths summary");
  await p.waitForFunction(()=>document.querySelector("#okiPaths").textContent.includes("439E"));
  assert.match(await p.innerText("#okiPaths"),/439E/);
  assert.match(await p.innerText("#okiPaths"),/43DA/);
  assert.match(await p.innerText("#ecuSource"),/P13.bin/);
  assert.match(await p.innerText("#ecuDiff"),/Впрыск/);
  assert.match(await p.innerText("#ecuRam"),/0382/);
  assert.match(await p.innerText("#ecuRam"),/030A/);
  assert.match(await p.innerText("#ecuRam"),/0254/);
  assert.match(await p.innerText("#okiPaths"),/2FF3/);
  assert.match(await p.innerText("#okiPaths"),/3FA4/);
  assert.match(await p.innerText("#ecuDiff"),/Интеграл ХХ/);
  await p.click("#ramPin");
  await p.setViewportSize({width:390,height:844});
  assert(await p.evaluate(()=>{const d=document.querySelector("#romTools");return d.scrollWidth<=d.clientWidth+2}));
  await p.click("#restart");
  assert.doesNotMatch(await p.innerText("#ecuRam"),/0382/);
  assert.deepEqual(errors,[]);console.log("PASS ecuview");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
