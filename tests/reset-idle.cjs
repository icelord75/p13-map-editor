// Long ROM runs (tens of seconds of model time): the ROM idle control holds the idle by itself.
// One instruction = 1 µs, so these runs take about a minute of compute together.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const physics=html.slice(html.indexOf("const transmissions="),html.indexOf("function carStep("));
const cpuCode=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const run=vm.runInNewContext(helper("ectRaw")+helper("benchAir")+physics+cpuCode+"\nresetDriveEngine",{_t:s=>s});
const rom=fs.readFileSync(path.join(process.argv[2],"Ab0VE_P13.bin"));
const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
const framesOf=cpu=>Array.from(cpu.crank.torqueFrames).filter(frame=>frame.rom&&frame.started);
// 20 frames of 50 ms = 1 s.
const lastSeconds=(frames,seconds)=>frames.slice(-20*seconds);

// 1. Warm 88 °C, closed plate, neutral: the ROM closes its idle loop (0216.6) on the target
// 0286 = 2757 FRT ticks per 6 teeth = 680 rpm and brings the engine there by moving the EACV.
const warm=run(rom,{edges:5600});
const warmFrames=framesOf(warm),warmTail=lastSeconds(warmFrames,3);
assert.ok(!warm.crank.stopped);
assert.equal(warm.crank.rom.idlePeriod,2757);
assert.ok(warmTail.every(frame=>frame.rom.idleControl));
const target=1875000/warm.crank.rom.idlePeriod;
const warmRpm=warmTail.map(frame=>frame.after),warmIdle=mean(warmRpm);
assert.ok(Math.abs(warmIdle-target)<=100,"warm idle "+warmIdle);
assert.ok(Math.max(...warmRpm)-warmIdle<=50&&warmIdle-Math.min(...warmRpm)<=50,"warm idle spread");
// The flare after start lies above the target; the ROM closes the EACV to come down.
const flare=Math.max(...warmFrames.map(frame=>frame.after));
assert.ok(flare>warmIdle+100);
assert.ok(warmTail.at(-1).rom.eacv<warmFrames[40].rom.eacv);
// The ROM speed byte agrees with the shaft model: rpm = 1875000 / r_period (00AE).
assert.ok(warmTail.every(frame=>Math.abs(1875000/frame.rom.period-frame.after)<=25));
assert.equal(warm.crank.rom.now,0);
console.log("PASS warm idle: flare",Math.round(flare),"→",Math.round(warmIdle),"RPM over the last 3 s (ROM target",
  Math.round(target)+"), spread",Math.round(Math.min(...warmRpm)),"…",Math.round(Math.max(...warmRpm)),
  ", EACV",warmTail.at(-1).rom.eacv,", advance",(warmTail.at(-1).rom.advance*60/256).toFixed(1),"°");

// 2. Cold 20 °C: the ROM keeps the idle loop open and holds the fast idle with a wider EACV
// and longer pulses, so the idle is higher than warm.
const cold=run(rom,{ect:20,edges:1500});
const coldTail=lastSeconds(framesOf(cold),1);
assert.ok(!cold.crank.stopped);
assert.ok(coldTail.every(frame=>!frame.rom.idleControl));
const coldIdle=mean(coldTail.map(frame=>frame.after));
assert.ok(coldIdle>warmIdle+100,"cold idle "+coldIdle);
assert.ok(mean(coldTail.map(frame=>frame.rom.eacv))>mean(warmTail.map(frame=>frame.rom.eacv))*1.3);
assert.ok(mean(coldTail.map(frame=>frame.rom.pulse))>mean(warmTail.map(frame=>frame.rom.pulse)));
console.log("PASS cold idle",Math.round(coldIdle),"RPM vs warm",Math.round(warmIdle),"; EACV",coldTail.at(-1).rom.eacv,
  "vs",warmTail.at(-1).rom.eacv);

// 3. A/C switched on at 8 s: the ROM closes the compressor clutch (0225.0), adds the A/C
// share to the EACV command and the engine keeps running under the compressor torque.
// The integral reloads to base + learned value 030E; the bench has no O2 feedback, so 030E
// stays at its default and the idle sags before the loop pulls it back.
const acOn=8e6;
const ac=run(rom,{edges:3000,driveInput:step=>({gear:"N",gas:0,brake:0,clutch:1,ac:step>=acOn})});
const acFrames=framesOf(ac),before=acFrames.filter(frame=>frame.step<acOn),after=acFrames.filter(frame=>frame.step>=acOn+1e6);
assert.ok(!ac.crank.stopped);
assert.equal(ac.crank.teeth.length,3000);
assert.ok(before.every(frame=>!frame.rom.acClutch));
assert.ok(after.every(frame=>frame.rom.acClutch));
assert.ok(ac.m[0x244]|ac.m[0x245]);
const sag=Math.min(...after.map(frame=>frame.after));
assert.ok(sag>300,"A/C sag "+sag);
assert.ok(after.at(-1).after>sag+50);
// The reload drops the command below the pre-A/C value; then the loop opens the valve again.
const reloaded=Math.min(...acFrames.filter(frame=>frame.step>=acOn&&frame.step<acOn+1e6).map(frame=>frame.rom.eacv));
assert.ok(reloaded<before.at(-1).rom.eacv-1000);
assert.ok(after.at(-1).rom.eacv>after[0].rom.eacv+500);
console.log("PASS A/C at idle: clutch on, EACV",before.at(-1).rom.eacv,"→ reload",reloaded,"→",after.at(-1).rom.eacv,
  ", lowest",Math.round(sag),"RPM, then",Math.round(after.at(-1).after),"RPM (030E unlearned: no O2 on the bench)");
