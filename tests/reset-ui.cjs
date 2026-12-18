const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const {chromium}=require("playwright-core"),assert=require("node:assert/strict"),path=require("node:path");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(4500);
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  await p.setInputFiles("#fileIn",path.join(testRomDir,"P13.bin"));
  await p.click("#bench");await p.click("#resetLab summary");
  await p.waitForFunction(()=>document.querySelector("#resetLab pre").textContent.length>0);
  const event=k=>p.click('[data-event="'+k+'"]'),out=()=>p.innerText("#resetLab pre");
  assert.match(await out(),/1116/);
  assert.match(await out(),/20 \/ 20 \/ 80 \/ 80/);
  await event("t3");await event("t3");await event("service");
  assert.match(await out(),/RTI 2\n.*1 \/ 0 \/ 0/);
  await p.click("#cpuReset");await event("run");
  assert.match(await out(),/RTI 400\n.*200 \/ 20 \/ 1/);
  await p.check("#resetLab input:not(#cpuDriveNoIgf)");await event("t0");
  assert.match(await out(),/· T0 · возвратов RTI 400/);
  await p.uncheck("#resetLab input:not(#cpuDriveNoIgf)");assert.match(await out(),/RTI 401/);
  await p.selectOption("#adcBoot","101");assert.match(await out(),/код 4C/);
  assert.equal(await p.isDisabled('[data-event="t3"]'),true);
  await p.selectOption("#adcBoot","128");assert.match(await out(),/1116/);
  await p.selectOption("#serialBoot","missing");assert.match(await out(),/код 53/);
  await p.selectOption("#serialBoot","slow");assert.match(await out(),/SRSTAT = 0006/);
  await p.selectOption("#serialBoot","ok");assert.match(await out(),/1116/);
  await p.selectOption("#adcSelfTest","first");assert.match(await out(),/код 54/);
  await p.selectOption("#adcSelfTest","second");assert.match(await out(),/FFFF \/ 0007/);
  await p.selectOption("#adcSelfTest","normal");assert.match(await out(),/1116/);
  await p.selectOption("#serialTimerTest","stalled");assert.match(await out(),/код 55/);
  await p.selectOption("#serialTimerTest","ready");assert.match(await out(),/1116/);
  await p.selectOption("#bootInputs","high");assert.match(await out(),/3D \/ CF · TMR3 = 9FF6/);
  assert.ok(await p.isEnabled("#cpuDrive"));
  await p.keyboard.press("Escape");
  await p.setInputFiles("#fileIn",path.join(testRomDir,"P13.bin"));
  await p.waitForFunction(()=>document.querySelector("#fname").textContent==="P13.bin");
  await p.click("#bench");
  await p.click("#resetLab summary");
  // 600 CKP edges (about 4 s of model time) take a few seconds in the browser.
  p.setDefaultTimeout(60000);
  await p.click("#cpuDrive");
  assert.match(await p.innerText("#cpuDriveReport"),/300 → [89]\d\d об\/мин · фронтов CKP: 600 · фаза сохранена · впрыск 9\d · искра \d+ · ROM видит MAP \d+, ECT 39, TPS 120 · средний импульс \d+ тиков · 0098\/0099 = 0000 · 0210\/0212 = 0000\/0000 · холостой ход ROM: цель 680 об\/мин, регулятор замкнут, EACV \d+, угол [\d.]+° · O2 [\d.]+ В, λ [\d.]+, петля O2 разомкнута, 0160 = 8000, 030E = 0600/);
  await p.click("#cpuDriveControls");
  // The bench is cold (20 °C, code 160) and the ROM reads it from the first instruction.
  // Before that the first 50 ms ran at 88 °C and the ROM kept code 39 to the end of the run.
  assert.match(await p.innerText("#cpuDriveReport"),/· N · 0\.0 км\/ч · ROM видит MAP \d+, ECT 160, TPS 120 .*0098\/0099 = 0000/);
  await p.check("#cpuDriveNoIgf");
  await p.click("#cpuDrive");
  // Without IGF the ROM sets code 15 (0210.14), cuts fuel and the engine stops (edge 136 since the HOPE MAP line and the
  // 440 cm³/min model injector: the shaft runs a little faster before the cut; it was edge 122).
  assert.match(await p.innerText("#cpuDriveReport"),/Двигатель остановился · фронтов CKP 136 · .*0210\/0212 = 4000\/0000/);
  assert.deepEqual(errors,[]);console.log("PASS reset UI");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
