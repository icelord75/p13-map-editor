const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const physics=html.slice(html.indexOf("const transmissions="),html.indexOf("function carStep("));
const cpuCode=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
// Live sensors use the bench conversions: ECT/IAT codes and the manifold pressure model.
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const slice=html.slice(html.indexOf("function okiSlice("),html.indexOf("function okiOxygen("));
const [run,okiSlice]=vm.runInNewContext("var VBAT_DIV="+/const VBAT_DIV=([0-9.]+);/.exec(html)[1]+";\n"+helper("ectRaw")+helper("mapRawKpa")+helper("kpaMapRaw")+helper("benchAir")+helper("rd")+physics+cpuCode+slice+
  "\n[resetDriveEngine,okiSlice]",{_t:s=>s});
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));
const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
const pulsesOf=run=>Array.from(run.crank.outputs).filter(e=>e.kind==="injectEnd");
const sparksOf=run=>Array.from(run.crank.outputs).filter(e=>e.kind==="spark");
// A full injector pulse carries fuel; deadtime alone is about 140 ticks at 13.7 V, the old LC bug gave 224-tick pulses.
// On the HOPE MAP line the ROM reads a lower load byte during the run-up, so warm pulses are 750…1900 ticks (was 1000…1900).
const fullPulses=run=>pulsesOf(run).filter(e=>e.width>500);
function checkSynchronizedRun(run,label){
  const teeth=Array.from(run.crank.teeth),locked=teeth.findIndex(t=>t.path.includes(0x0355));
  assert.equal(run.m[0xd4],0x63,label);
  assert.ok(run.firstT3&&run.returns>144,label);
  assert.equal(teeth.length,144,label);
  assert.equal(locked,31,label);
  for(const t of teeth.slice(locked)){
    assert.equal(t.state&4,4,label);
    assert.equal(t.tooth,t.index%6,label);
    assert.equal(t.cycle,(t.index+21)%24,label);
    assert.equal(t.period,(t.capture-teeth[t.index-1].capture)&65535,label);
    assert.equal(t.dtc&0xc0,0,label);
    assert.equal(t.out&1,0,label);
  }
  const pulses=pulsesOf(run),sparks=sparksOf(run).filter(e=>e.commandEdge>=locked);
  assert.equal(pulses.length,19,label);
  assert.ok(pulses.every((e,i)=>!i||e.channel===(pulses[i-1].channel+1)%4),label);
  assert.ok(pulses.every((e,i)=>!i||e.commandEdge>pulses[i-1].commandEdge),label);
  // Every pulse carries fuel. When LC set DD=1, CMPB at 21CF compared words, the load
  // prediction ran at any dMAP and dropped r_load to 0 at dMAP = 0 (224-tick pulses).
  assert.equal(fullPulses(run).length,19,label);
  assert.ok(sparks.length>=18,label);
  // Sparks follow every 6 edges; a gap of 5 is the advance crossing a tooth while RPM rises.
  // The same LC bug made r_load jump and moved one spark to edge 101 in five images.
  const gaps=sparks.slice(1).map((e,i)=>e.commandEdge-sparks[i].commandEdge);
  // Longer gaps come where the spark tooth changes: tooth 0 before the tooth handler copied the cranking
  // angle (048D; with a 10.24 ms T3 the first copy can come before 038E is filled, gap 9), and the switch
  // between the cranking angle and the spark on tooth 5 (068B…06B1, gap 8), as in reset-crank.
  // With r0…r7 in the RAM of their LRB the angle 02B8 is 0 while cranking (it was FFh from a register
  // of another task), so the first timed spark goes to tooth 5 with a fraction: gap 11 at 20 °C.
  assert.ok(gaps.every(gap=>gap>=5&&gap<=11)&&gaps.filter(gap=>gap>6).length<=2,label+" "+gaps);
  assert.equal(run.crank.rom.request,0,label);
  assert.equal(run.crank.rom.now,0,label);
  assert.equal(run.crank.rom.codes,0,label); // 0210…0213, with codes 24 (knock circuit) and 41 (O2 heater)
  return {teeth,locked,pulses,sparks};
}

// 1. Warm engine (88 °C) on neutral: the ROM reads the bench sensors and computes the pulses itself.
const cpu=run(rom),crank=cpu.crank;
const {teeth,locked}=checkSynchronizedRun(cpu,"P13");
assert.equal(cpu.firstT3.vector,0x16c); // the first 10.24 ms T3 interrupts the running background loop
assert.ok(teeth.slice(1).every((t,i)=>t.rpm>0&&t.step>teeth[i].step&&!t.late));
assert.ok(teeth.at(-1).rpm-teeth[0].rpm>=150);
const avg=samples=>samples.reduce((s,t)=>s+t.period,0)/samples.length;
assert.ok(avg(teeth.slice(-12))<avg(teeth.slice(1,13))*0.80);
const frames=Array.from(crank.torqueFrames).filter(frame=>frame.rom);
assert.ok(frames.length>=30);
for(let i=10;i<frames.length;i++){
  const rom=frames[i].rom,now=frames[i].sensor,recent=frames.slice(i-4,i+1).map(f=>f.sensor.map);
  // The ROM MAP byte (00E1) follows the 0074 samples with a lag of up to four 50 ms bench frames
  // (during cranking 00E1 changes every second frame).
  assert.ok(rom.map>=Math.min(...recent)-2&&rom.map<=Math.max(...recent)+2,"MAP "+i);
  assert.ok(Math.abs(rom.ect-now.ect)<=1,"ECT "+i);
  assert.equal(rom.iat,now.iat,"IAT "+i);
  assert.equal(rom.tps,Math.min(255,4*now.tps),"TPS "+i);
}
assert.equal(crank.rom.warm,0x40);
assert.ok(Math.abs(32*crank.rom.eacvDuty-crank.rom.eacvTarget)<=crank.rom.eacvTarget*.03);
const warmPulse=mean(fullPulses(cpu).map(e=>e.width));
console.log("PASS ROM neutral run-up with live sensors",Math.round(teeth[0].rpm),"→",Math.round(teeth.at(-1).rpm),
  "RPM, MAP code",frames.at(-1).rom.map,", ECT code",crank.rom.ect,", mean full pulse",Math.round(warmPulse),"ticks");

// 2. Throttle and coolant temperature change the ROM pulse.
const cold=run(rom,{ect:20});
checkSynchronizedRun(cold,"20 °C");
assert.ok(cold.crank.rom.warm>crank.rom.warm); // 0x48 at 20 °C vs 0x40 warm, 1.6 s after start
const coldPulse=mean(fullPulses(cold).map(e=>e.width));
assert.ok(coldPulse>warmPulse*1.4);
const open=run(rom,{driveInput:()=>({gear:"N",gas:.4,brake:0,clutch:1})});
const openFrames=Array.from(open.crank.torqueFrames).filter(frame=>frame.rom);
assert.ok(mean(openFrames.map(f=>f.rom.map))>mean(frames.map(f=>f.rom.map))+25);
const openPulse=mean(fullPulses(open).map(e=>e.width));
assert.ok(openPulse>warmPulse*1.25);
// The advance after start ramps per T3 tick; in 1.6 s the open plate gains about 95 rpm over the closed one.
assert.ok(open.crank.teeth.at(-1).rpm>teeth.at(-1).rpm+75,"open "+open.crank.teeth.at(-1).rpm);
console.log("PASS throttle 40 % and 20 °C coolant: mean full pulse",Math.round(openPulse),"and",Math.round(coldPulse),
  "vs",Math.round(warmPulse),"ticks with a closed plate at 88 °C");

// 2a. Temperatures set on the bench act from the first instruction, as the ect/iat options do.
// The reset code reads ECT before the first 50 ms frame; a warm first frame gave 1876-tick pulses at 5 °C.
for(const t of [20,5]){
  const byOption=run(rom,{ect:t,iat:t}),byBench=run(rom,{driveInput:()=>({gear:"N",gas:0,brake:0,clutch:1,ect:t,iat:t})});
  const first=Array.from(byBench.crank.torqueFrames).find(frame=>frame.rom);
  assert.ok(Math.abs(first.rom.ect-first.sensor.ect)<=1,"first frame ECT at "+t+" °C");
  assert.deepEqual(pulsesOf(byBench).map(e=>e.width),pulsesOf(byOption).map(e=>e.width),"pulses at "+t+" °C");
  assert.equal(byBench.crank.rom.warm,byOption.crank.rom.warm);
}
console.log("PASS bench temperatures 20 °C and 5 °C reach the ROM from the first instruction");

// 3. Sensor faults reach the ROM diagnostics. The ROM confirms the request in 0098 about 2.1 s later
// (15 + 5 slow steps of 10 T3 ticks of 10.24 ms), so these runs take 500 edges (3.5…4.5 s): the request
// clears and the code bit stays in 0210.
for(const [label,tamper,bit] of [
  ["ECT code 2 → code 6",codes=>{codes.mux[10]=2},0x20],
  ["MAP 5 V → code 3",codes=>{codes.map=0xff00},0x04],
  ["IAT code 0 → code 10",codes=>{codes.mux[2]=0},0x200]]){
  const faulty=run(rom,{tamper,edges:500});
  assert.equal(faulty.crank.rom.now,bit,label);
  assert.equal(faulty.crank.rom.request,0,label);
}
console.log("PASS ROM confirms codes 6, 3 and 10 for ECT, MAP and IAT out of range");

// 4. Without IGF the ROM sets code 15 and cuts fuel; the shaft runs down and stops.
const cut=run(rom,{igf:false});
const cutTeeth=Array.from(cut.crank.teeth);
const active=Array.from(crank.torqueFrames).filter(frame=>frame.started),inactive=Array.from(cut.crank.torqueFrames);
assert.equal(cut.m[0xd4],0x63);
assert.equal(cut.crank.stopped,true);
assert.ok(cutTeeth.length<144);
assert.ok(cutTeeth.some(t=>(t.dtc&0x40)&&(t.out&1)));
assert.equal(cut.crank.rom.now&0x4000,0x4000);
assert.ok(cutTeeth.slice(31).every(t=>t.state&4));
assert.equal(pulsesOf(cut).length,8);
// Combustion power is spread over four frames, so compare the mean change with and without strokes.
const change=frames=>mean(frames.map(frame=>frame.after-frame.before));
assert.ok(change(active.filter(frame=>frame.strokes>0))>change(active.filter(frame=>!frame.strokes)));
const lastFuel=inactive.findLastIndex(frame=>frame.strokes>0);
assert.ok(lastFuel>0&&inactive.length-lastFuel>=8);
assert.ok(inactive.slice(lastFuel+2).every(frame=>!frame.strokes&&frame.after<frame.before));
assert.equal(inactive.at(-1).after,0);
console.log("PASS actuator-to-shaft feedback, sustained IGF loss cuts fuel and stops the engine at edge",
  cutTeeth.length,"; warm run reaches",Math.round(teeth.at(-1).rpm),"RPM");

// Combustion starts near step 600000 (frame 12 of 50 ms), so neutral lasts until 700000.
const shifted=run(rom,{driveInput:step=>({
  gear:step<700000?"N":step<1150000?"1":"2",gas:.24,brake:0,clutch:.983
})});
const shiftFrames=Array.from(shifted.crank.torqueFrames).filter(frame=>frame.started);
assert.deepEqual([...new Set(shiftFrames.map(frame=>frame.gear))],["N","1","2"]);
assert.ok(shiftFrames.some(frame=>frame.gear==="1"&&frame.speed>0));
assert.equal(shifted.crank.teeth.length,144);
assert.ok(shifted.crank.teeth.slice(locked).every(t=>(t.state&4)&&!(t.dtc&0xc0)));
// The pulse of edge 139 may still be open when the 144-edge run stops.
assert.ok(fullPulses(shifted).length>=18);
// First gear with the brake on right after the first strokes stalls the closed-plate engine.
const stalled=run(rom,{driveInput:step=>({
  gear:step<550000?"N":"1",gas:0,brake:.7,clutch:.8
})});
assert.equal(stalled.crank.stopped,true);
assert.equal(stalled.crank.torqueFrames.at(-1).after,0);
assert.ok(stalled.crank.teeth.length<144);
// A/C switch from the start: the ROM reads it (0224.0) and the engine keeps running. The clutch
// relay waits after start; the long idle run below checks it.
const withAc=run(rom,{driveInput:()=>({gear:"N",gas:0,brake:0,clutch:1,ac:true})});
assert.ok(!withAc.crank.stopped);
assert.equal(withAc.crank.teeth.length,144);
assert.equal(withAc.m[0x224]&1,1);
const restarted=run(rom);
assert.equal(restarted.m[0xd4],0x63);
assert.equal(restarted.crank.teeth.at(-1).rpm,teeth.at(-1).rpm);
console.log("PASS ROM N → 1 → 2 with wheel load, stall, repeat from RESET");

const images=fs.readdirSync(testRomDir).filter(file=>/p13.*\.bin$/i.test(file));
assert.equal(images.length,14);
const angles=[];
// HondaOLD archive (30.12.2026): not among the hashed reference images of the continuous trace, so it must refuse them
const notReference=new Set(["P13-Q00.bin","P13-G00.bin"]);
for(const file of images){
  const image=fs.readFileSync(path.join(testRomDir,file));
  if(notReference.has(file)){assert.throws(()=>run(image),/проверенных образов P13/,file);continue;}
  const imageRun=file==="P13.bin"?cpu:run(image);
  checkSynchronizedRun(imageRun,file);
  // The ignition angle 02B8 = base 02AA + signed corrections (EXTND), clamped to 0…FFh.
  // The separate okiSlice interpreter runs 26CD–27A0 on the same RAM and must agree.
  const ram=Uint8Array.from(imageRun.m);
  okiSlice(image,ram,0x26cd,0x27a0,0x200);
  assert.equal(imageRun.m[0x2b8],ram[0x2b8],file+" 02B8");
  assert.ok(imageRun.m[0x2b8]>0&&imageRun.m[0x2b8]<255,file+" 02B8 clamped");
  angles.push(imageRun.m[0x2b8]);
}
const modified=Buffer.from(rom);
modified[0x6000]^=1;
assert.throws(()=>run(modified),/проверенных образов P13/);
console.log("PASS RESET → injection and spark on all",angles.length,"reference P13 images ("+notReference.size+" others refused); 02B8 matches okiSlice,",
  Math.min(...angles),"…",Math.max(...angles));
