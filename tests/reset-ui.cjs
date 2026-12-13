const {chromium}=require("playwright-core"),assert=require("node:assert/strict"),path=require("node:path");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(4500);
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  await p.setInputFiles("#fileIn",path.join(process.argv[2],"P13.bin"));
  await p.click("#bench");await p.click("#resetLab summary");
  await p.waitForFunction(()=>document.querySelector("#resetLab pre").textContent.length>0);
  const event=k=>p.click('[data-event="'+k+'"]'),out=()=>p.innerText("#resetLab pre");
  assert.match(await out(),/0A05/);
  await event("t3");await event("t3");await event("service");
  assert.match(await out(),/RTI 2\n.*1 \/ 0 \/ 0/);
  await p.click("#cpuReset");await event("run");
  assert.match(await out(),/RTI 400\n.*200 \/ 20 \/ 1/);
  await p.check("#resetLab input");await event("t0");
  assert.match(await out(),/· T0 · возвратов RTI 400/);
  await p.uncheck("#resetLab input");assert.match(await out(),/RTI 401/);
  await p.selectOption("#adcBoot","101");assert.match(await out(),/код 4C/);
  assert.equal(await p.isDisabled('[data-event="t3"]'),true);
  await p.selectOption("#adcBoot","128");assert.match(await out(),/0A05/);
  assert.deepEqual(errors,[]);console.log("PASS reset UI");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
