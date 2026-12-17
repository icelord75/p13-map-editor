const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const source=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
const boot=vm.runInNewContext(source+"\nresetCrankEngine",{_t:s=>s});
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));

for(const scenario of [{rpm:300},{rpm:600},{rpm:300,omitCyp:true}]){
  const cpu=boot(rom,scenario),crank=cpu.crank;
  const teeth=Array.from(crank.teeth);
  // With a 10.24 ms T3 the first overflow interrupts the running background loop (not the wait at 1ED2).
  assert.equal(cpu.firstT3.vector,0x16c);
  assert.ok(cpu.slowTasks.task200.completed);
  assert.equal(cpu.pc,0x1ed5);
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(crank.handoff,cpu.pc);
  assert.equal(teeth.length,7);
  assert.deepEqual(teeth.map(t=>t.tooth),[0,1,2,3,4,5,0]);
  assert.deepEqual(teeth.filter(t=>t.path.includes(0x0280)).map(t=>t.index),[6]);
  assert.deepEqual(teeth.filter(t=>t.path.includes(0x02dd)).map(t=>t.index),scenario.omitCyp?[]:[3]);
  assert.deepEqual(teeth.map(t=>t.cycle),scenario.omitCyp?[3,4,5,6,7,8,9]:[3,4,5,0,1,2,3]);
  assert.ok(teeth.every(t=>t.path.includes(0x03f0)&&(t.state&8)));
  assert.ok(teeth.every(t=>!(t.state&4)),"This path has not yet armed injection synchronization");
  assert.equal(teeth[0].period,0);
  for(let i=1;i<teeth.length;i++){
    const t=teeth[i],captureDelta=(t.capture-teeth[i-1].capture)&65535;
    assert.equal(t.period,captureDelta);
    assert.ok(Math.abs(t.period-crank.toothPeriod)<=6,"Unexpected virtual tooth period"); // interrupt latency: up to 6 FRT ticks
  }
  assert.equal(crank.interrupts.length,14);
  for(let i=0;i<14;i++){
    const event=crank.interrupts[i];
    assert.equal(event.vector,i%2?0x000a:0x0008);
    assert.equal(event.entry,i%2?0x01eb:0x01b2);
    assert.equal(event.returned,i<13);
  }
  console.log("PASS cold RESET → CKP/TDC/CYP phase → 1ED5",scenario.rpm,
    scenario.omitCyp?"with CYP omitted":"with CYP",teeth.map(t=>t.cycle).join("/"));
}

// Keep running the same ROM after the first handoff. The selected virtual
// speeds put a 16-bit FRT rollover inside the synchronized part of the run.
for(const rpm of [200,300]){
  const cpu=boot(rom,{rpm,verifyRevolutions:true});
  const crank=cpu.crank,teeth=Array.from(crank.teeth);
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(crank.handoff,0x1ed5);
  assert.equal(teeth.length,96);
  const locked=teeth.findIndex(t=>t.path.includes(0x0355));
  assert.equal(locked,31);
  assert.ok(teeth.slice(0,locked).every(t=>!(t.state&4)));
  assert.equal(teeth.filter(t=>t.path.includes(0x0355)).length,1);
  assert.ok(teeth.length-1-locked>=5*12);
  assert.deepEqual(teeth.filter(t=>t.cyp).map(t=>t.index),[3,27,51,75]);
  for(const t of teeth.slice(locked)){
    assert.equal(t.state&4,4);
    assert.equal(t.state&0xc0,0);
    assert.equal(t.tooth,t.index%6);
    assert.equal(t.cycle,(t.index+21)%24);
    assert.equal(t.period,(t.capture-teeth[t.index-1].capture)&65535);
    assert.ok(Math.abs(t.period-crank.toothPeriod)<=6); // interrupt latency: up to 6 of 6250 FRT ticks at 200 RPM
  }
  assert.ok(teeth.slice(locked+1).some(t=>t.capture<teeth[t.index-1].capture));
  const overflowIRQs=Array.from(crank.interrupts).filter(irq=>irq.vector===0x10);
  assert.ok(overflowIRQs.length>0);
  assert.ok(overflowIRQs.every(irq=>irq.entry===0x0170&&irq.returned));
  assert.ok(crank.interrupts.every(irq=>irq.returned));
  console.log("PASS synchronized crank",rpm,"RPM, 0127.2 at edge",locked,
    "then",teeth.length-1-locked,"edges, FRT overflow IRQs",overflowIRQs.length);
}

for(const rpm of [200,300]){
  const cpu=boot(rom,{rpm,verifyRevolutions:true});
  const events=Array.from(cpu.crank.commands);
  const select=kind=>events.filter(event=>event.kind===kind);
  const injections=select("inject");
  // Constant MAP 160: r_load 00E3 = 160. The ROM cranking pulse is 4816 ticks at 200 RPM and 4295 at
  // 300 RPM (4 µs ticks). The lock edge 31 injects at once; then the ROM ends each pulse at a fixed
  // angle, so it starts on tooth 0 at 200 RPM and on tooth 5 at 300 RPM.
  const first=rpm===200?36:35;
  assert.deepEqual(injections.map(e=>e.edge),[31,...Array.from({length:8},(_,i)=>first+6*i)]);
  assert.deepEqual(injections.map(e=>e.addr),[0x4e,0x50,0x52,0x4c,0x4e,0x50,0x52,0x4c,0x4e]);
  assert.equal(cpu.m[0xe3],cpu.m[0xe1]);
  for(const e of injections){
    assert.equal(e.pc,0x0585);
    assert.equal(e.tooth,e.edge===31?1:first%6);
    assert.equal(e.cycle,(e.edge+21)%24);
    assert.ok(e.width>2500);
    const sequence=rom[0x57c3+e.cycle];
    assert.ok(e.selection===0x0383||e.selection===0x03bb);
    assert.equal(e.channel,(sequence>>>(e.selection===0x0383?0:2))&3);
    assert.ok(e.mask&(1<<e.channel));
    assert.equal(e.value,Math.min(0xffff,e.width+e.trim));
    assert.ok(e.value>0);
  }
  const blocked=cpu.crank.teeth[81];
  assert.equal(blocked.state&4,4);
  assert.equal(blocked.dtc&0x40,0x40);
  assert.equal(blocked.out&1,1);
  assert.equal(select("extend").length,0);

  const sparks=select("spark"),dwell=select("dwell");
  assert.equal(sparks.length,11);
  assert.ok(dwell.some(e=>e.value>0));
  for(const [commands,armKind,pc,addr] of [[sparks,"armSpark",0x01d9,0x62],[dwell,"armDwell",0x01c7,0x64]]){
    // An arm on the last edge (95) has no following edge to load the timer.
    const armed=select(armKind).filter(e=>e.edge+1<cpu.crank.teeth.length);
    assert.equal(armed.length,commands.length);
    for(let i=0;i<commands.length;i++){
      const e=commands[i],arm=armed[i];
      assert.equal(e.pc,pc);
      assert.equal(e.addr,addr);
      assert.equal(e.edge,arm.edge+1);
      assert.equal(e.tooth,arm.tooth);
      assert.equal(e.cycle,arm.cycle);
      assert.equal(e.delay,arm.value);
      const elapsed=(e.timerRead-e.capture)&65535;
      assert.equal(e.value,Math.max(0,e.delay-elapsed));
    }
  }
  // Then the ROM switches to the slow cranking spark on tooth 5 with fraction 0, so the delay is 0: without
  // IGF, code 15 (index 24h) waits for its second confirmation in 00F1; 0682 sets 0132.0 and 069F -> 06B1
  // (r_tdc_timeout 01A1 stays at 2Dh on this path). Sparks before the switch use r_spark_tooth as the
  // tooth handler copied it on tooth 5 (048D, only while P2.3 = 0); how many of them carry the cranking
  // angle of 038E depends on the T3 tick phase before synchronization.
  const arms=select("armSpark"),switchAt=arms.findIndex(e=>e.setting===5&&e.fraction===0);
  assert.ok(switchAt>=1&&switchAt<=4,"slow spark from arm "+switchAt);
  assert.ok(arms.slice(switchAt).every(e=>e.setting===5&&e.fraction===0));
  assert.ok(sparks.slice(switchAt).every(e=>e.delay===0&&e.value===0));
  const gaps=sparks.slice(1).map((e,i)=>e.edge-sparks[i].edge);
  assert.ok(gaps.every((gap,i)=>i+1===switchAt?gap>=5&&gap<=8:gap===6),"spark gaps "+gaps);
  console.log("PASS synchronized ROM commands",rpm,"RPM, inject",injections.length,
    "spark",sparks.length,"dwell",dwell.length);
}

// The injector circuit check (code 16, 0622…062B) runs only in variants with r_cfg_var1 bit 2 or 3 (6CFF:
// 2 and 3, 49 states / California). Stock JDM P13.bin maps its configuration index only to variants 5 and 6
// (6D56: ff ff ff 06 05 ff …), so it never reads injector feedback. Ab0VE maps index 0 to variant 2; the
// feedback runs below use it to check that ROM path.
{
  const stock=boot(rom,{rpm:300,verifyRevolutions:true,edges:144,injectorDiagnosticProfile:true,
    feedback:{injector:true,igf:true}});
  assert.equal(rom[0x6d56],0xff);
  assert.ok(!stock.crank.feedback.some(r=>r.mask===8));
  assert.ok(stock.crank.feedback.some(r=>r.mask===16));
  assert.equal(stock.m[0x11f]&4,0);
  console.log("PASS stock P13: no injector circuit check (JDM variants 5/6)");
}
const tuned=fs.readFileSync(path.join(testRomDir,"Ab0VE_P13.bin"));
const feedbackRun=(rpm,feedback)=>boot(tuned,{
  rpm,verifyRevolutions:true,edges:144,injectorDiagnosticProfile:true,feedback
});
const injectionsOf=cpu=>Array.from(cpu.crank.commands).filter(e=>e.kind==="inject");
for(const rpm of [200,300]){
  const cpu=feedbackRun(rpm,{injector:true,igf:true});
  const teeth=Array.from(cpu.crank.teeth),responses=Array.from(cpu.crank.feedback);
  const injections=injectionsOf(cpu);
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(cpu.m[0x3a9],2);
  assert.equal(cpu.m[0x11f]&4,4);
  assert.equal(teeth.length,144);
  assert.ok(teeth.slice(31).every(t=>(t.state&4)&&!(t.dtc&0xc0)&&!(t.out&1)));
  assert.ok(teeth.every(t=>!(t.feedbackRequests&0x40)));
  // After the lock edge 31, cranking pulses (4295 ticks at 300 RPM, 4816 at 200 RPM) start on tooth 5
  // at 300 RPM and on tooth 0 at 200 RPM.
  const expectedEdges=rpm===300?[31,...Array.from({length:19},(_,i)=>35+i*6)]:[31,...Array.from({length:18},(_,i)=>36+i*6)];
  assert.deepEqual(injections.map(e=>e.edge),expectedEdges);
  for(let i=0;i<injections.length;i++){
    const e=injections[i];
    assert.equal(e.tooth,e.edge%6);
    assert.equal(e.cycle,(e.edge+21)%24);
    assert.equal(e.channel,(i+1)%4);
    assert.ok(e.value>2500);
  }
  const injectorReads=responses.filter(r=>r.mask===8),igfReads=responses.filter(r=>r.mask===16);
  assert.deepEqual(injectorReads.map(r=>r.readEdge),injections.map(e=>e.edge));
  assert.ok(injectorReads.every(r=>r.pc===0x062b&&r.commandPC===0x0585&&r.readEdge===r.commandEdge));
  assert.ok(igfReads.length>=20);
  assert.ok(igfReads.every(r=>r.pc===0x06d7&&r.readStep>=r.due));
  assert.ok(teeth.some(t=>t.igfTimeout===6));
  console.log("PASS injector + IGF feedback",rpm,"RPM,",injections.length,"injections,",
    injectorReads.length,"injector responses and",igfReads.length,"IGF reads");
}

const noIGF=feedbackRun(300,{injector:true});
assert.ok(noIGF.crank.feedback.some(r=>r.mask===8));
assert.ok(noIGF.crank.teeth.some(t=>(t.dtc&0x40)&&(t.out&1)));
assert.equal(injectionsOf(noIGF).length,9);

const noInjector=feedbackRun(300,{igf:true});
assert.ok(noInjector.crank.feedback.some(r=>r.mask===16));
assert.ok(noInjector.crank.teeth.some(t=>t.feedbackRequests&0x40));
assert.ok(!noInjector.crank.teeth.some(t=>t.dtc&0x40));
console.log("PASS independent missing IGF and injector feedback controls");

const peripheral=boot(tuned,{rpm:300,verifyRevolutions:true,edges:144,
  injectorDiagnosticProfile:true,feedback:{injector:true,igf:true},outputs:true});
const transitions=Array.from(peripheral.crank.outputs);
const commands=Array.from(peripheral.crank.commands);
const on=transitions.filter(e=>e.kind==="injectStart");
const off=transitions.filter(e=>e.kind==="injectEnd");
const injectionCommands=commands.filter(e=>e.kind==="inject");
assert.equal(peripheral.m[0xd4],0x63);
// 20 commands; the last pulse (edge 143) is still open when the run stops.
assert.equal(injectionCommands.length,20);
assert.equal(on.length,20);
assert.equal(off.length,19);
for(let i=0;i<off.length;i++){
  const cmd=injectionCommands[i];
  assert.equal(on[i].channel,(i+1)%4);
  assert.equal(on[i].channel,cmd.channel);
  assert.equal(off[i].channel,cmd.channel);
  assert.equal(on[i].step,cmd.step);
  assert.equal(on[i].commandEdge,cmd.edge);
  assert.equal(off[i].commandEdge,cmd.edge);
  assert.equal(off[i].step-on[i].step,4*cmd.value); // 4 µs injector tick = 4 instructions
}
const open=injectionCommands.at(-1).channel;
for(const addr of [0x4c,0x4e,0x50,0x52])
  if(addr!==0x4c+open*2)assert.equal(peripheral.read(addr),0xffff);
  else assert.ok(peripheral.read(addr)>0&&peripheral.read(addr)<=injectionCommands.at(-1).value);
assert.ok(!peripheral.crank.teeth.some(t=>t.dtc&0xc0||t.out&1));
const sparks=transitions.filter(e=>e.kind==="spark"&&e.commandEdge>=31);
const ignitionCommands=commands.filter(e=>e.kind==="spark");
// r0…r7 live in the RAM of their LRB, so the ignition code no longer reads registers of another task:
// the spark is commanded on edges 35, 41 … 143 instead of 33 … 141, and the 19th command (edge 143)
// has not expired when the run of 144 edges ends.
assert.equal(ignitionCommands.length,19);
assert.equal(sparks.length,18);
assert.equal(sparks[0].commandEdge,35);
for(let i=0;i<sparks.length;i++){
  const e=sparks[i],cmd=ignitionCommands[i];
  assert.equal(e.commandEdge,cmd.edge);
  assert.equal(e.step-cmd.step,Math.max(1,4*cmd.value));
  assert.ok(e.wasCharging);
  if(i)assert.equal(e.commandEdge-sparks[i-1].commandEdge,6);
}
const igf=Array.from(peripheral.crank.feedback).filter(e=>e.mask===16);
assert.ok(igf.length>=20);
for(const response of igf){
  const spark=transitions.find(e=>e.kind==="spark"&&e.commandEdge===response.commandEdge);
  assert.ok(spark,"IGF without a modeled spark");
  assert.equal(response.due,spark.step);
  assert.ok(response.readStep>=spark.step);
}
console.log("PASS virtual actuator timers: 19 closed injector pulses + 1 open, 18 synchronized sparks (19 commands) and IGF");
