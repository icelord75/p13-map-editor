// Long ROM runs (tens of seconds of model time): the ROM idle control holds the idle by itself.
// One instruction = 1 µs, so these runs take about a minute of compute together.
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const physics=html.slice(html.indexOf("const transmissions="),html.indexOf("function carStep("));
const cpuCode=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const run=vm.runInNewContext("var VBAT_DIV="+/const VBAT_DIV=([0-9.]+);/.exec(html)[1]+";\n"+helper("ectRaw")+helper("mapRawKpa")+helper("kpaMapRaw")+helper("benchAir")+physics+cpuCode+"\nresetDriveEngine",{_t:s=>s});
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));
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
assert.equal(warm.crank.rom.codes,0); // 0210…0213: no code, 24 (knock circuit) and 41 (O2 heater) included
console.log("PASS warm idle: flare",Math.round(flare),"→",Math.round(warmIdle),"RPM over the last 3 s (ROM target",
  Math.round(target)+"), spread",Math.round(Math.min(...warmRpm)),"…",Math.round(Math.max(...warmRpm)),
  ", EACV",warmTail.at(-1).rom.eacv,", advance",(warmTail.at(-1).rom.advance*60/256).toFixed(1),"°");

// O2 feedback on the stock image. The model sensor is hot from the start and switches around λ = 1.
// The ROM sets O2 ready (0218.0) after a lean reading (00DA <= 19h, 1750), closes the loop (011B.1)
// and trims the pulse with the multiplier 0160 around 8000h. With the loop closed and the idle loop
// on, step 4084…40FD moves the learned EACV base 030E up from its reset value 0600h.
const closedAt=warmFrames.findIndex(frame=>frame.rom.o2Loop);
assert.ok(closedAt>0&&warmFrames[closedAt].step<12e6,"O2 loop closes at "+warmFrames[closedAt]?.step);
const loopTail=warmFrames.slice(closedAt+40),o2Tail=lastSeconds(warmFrames,10);
assert.ok(loopTail.every(frame=>frame.rom.o2Loop&&frame.rom.o2Ready));
const mults=loopTail.map(frame=>frame.rom.o2Mult/0x8000);
assert.ok(mults.every(k=>Math.abs(k-1)<=.05),"O2 multiplier "+Math.min(...mults)+" … "+Math.max(...mults));
// 50 ms frames see the sensor cross the ROM rich/lean threshold 1Fh (3043) two or three times a second.
const crossings=o2Tail.slice(1).filter((frame,i)=>(frame.rom.o2>0x1f)!==(o2Tail[i].rom.o2>0x1f)).length;
assert.ok(crossings>=10&&crossings<=60,"O2 crossings "+crossings);
const lambdas=o2Tail.map(frame=>frame.lambda).filter(Number.isFinite),lambda=mean(lambdas);
assert.ok(Math.abs(lambda-1)<=.03,"lambda "+lambda);
const learned=warmTail.at(-1).rom.eacvLearn;
assert.equal(warmFrames[closedAt].rom.eacvLearn,0x600);
assert.ok(learned>=0x800,"030E "+learned.toString(16));
assert.ok(loopTail.every((frame,i)=>!i||frame.rom.eacvLearn>=loopTail[i-1].rom.eacvLearn));
console.log("PASS O2 loop on stock P13: closed at",(warmFrames[closedAt].step/1e6).toFixed(1),"s, multiplier",
  Math.min(...mults).toFixed(3),"…",Math.max(...mults).toFixed(3),", λ",lambda.toFixed(3),",",crossings,
  "crossings of 1Fh in 10 s, 030E 0600 →",learned.toString(16).toUpperCase());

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
// share 0244 (table 55D0 x IAT factor 0242, 600h at idle) to the EACV command and the engine keeps
// running under the compressor torque. romEngine.acTorque is fitted to that share, so the compressor
// alone barely moves the idle loop. The integral reloads to base + learned value 030E. At 8 s the O2 loop
// has only just closed and 030E is still near its reset value, so the reload drops the command and the
// idle sags before the loop pulls it back.
const acOn=8e6;
const ac=run(rom,{edges:3000,driveInput:step=>({gear:"N",gas:0,brake:0,clutch:1,ac:step>=acOn})});
const acFrames=framesOf(ac),before=acFrames.filter(frame=>frame.step<acOn),after=acFrames.filter(frame=>frame.step>=acOn+1e6);
assert.ok(!ac.crank.stopped);
assert.equal(ac.crank.teeth.length,3000);
assert.ok(before.every(frame=>!frame.rom.acClutch));
assert.ok(after.every(frame=>frame.rom.acClutch));
assert.equal(ac.m[0x244]|ac.m[0x245]<<8,0x600,"A/C share 0244");
const sag=Math.min(...after.map(frame=>frame.after));
assert.ok(sag>500,"A/C sag "+sag);
assert.ok(after.at(-1).after>sag+50);
// The reload drops the command below the pre-A/C value (5001 -> 4709 on P13.bin with 030E 0620h;
// 6619 -> 4818 on Ab0VE, which never learns 030E). Then the loop opens the valve again; the sag comes
// from that reload while the command climbs.
const reloaded=Math.min(...acFrames.filter(frame=>frame.step>=acOn&&frame.step<acOn+1e6).map(frame=>frame.rom.eacv));
assert.ok(reloaded<before.at(-1).rom.eacv-150,"reload "+before.at(-1).rom.eacv+" -> "+reloaded);
assert.ok(after.at(-1).rom.eacv>after[0].rom.eacv+500);
console.log("PASS A/C at idle: clutch on, EACV",before.at(-1).rom.eacv,"→ reload",reloaded,"→",after.at(-1).rom.eacv,
  ", lowest",Math.round(sag),"RPM, then",Math.round(after.at(-1).after),"RPM, 030E",after.at(-1).rom.eacvLearn.toString(16).toUpperCase());

// 4. Tuned images for comparison: Ab0VE and FAST-TRACK zero the ECT thresholds of the O2 loop admission
// table 523F…5246 (ba 00 a9 00 ba 00 a9 00; stock ba 28 a9 4f ba 2e a9 5a), so the loop never closes, the multiplier stays at 8000h and 030E keeps its reset value 0600h.
for(const file of ["Ab0VE_P13.bin","H22A_P13_FAST-TRACK_TUNE_RACING.bin"]){
  const image=fs.readFileSync(path.join(testRomDir,file));
  assert.ok([0x5240,0x5242,0x5244,0x5246].every(a=>image[a]===0),file);
  const tuned=run(image,{edges:2500}),frames=framesOf(tuned);
  assert.ok(!tuned.crank.stopped,file);
  assert.equal(tuned.crank.teeth.length,2500,file);
  assert.ok(frames.every(frame=>!frame.rom.o2Loop),file);
  assert.ok(frames.slice(40).every(frame=>frame.rom.o2Mult===0x8000&&frame.rom.eacvLearn===0x600),file);
  assert.equal(tuned.crank.rom.codes,0,file);
  console.log("PASS",file,"O2 loop stays open (523F thresholds 0), 030E 0600, idle",Math.round(frames.at(-1).after),"RPM");
}
