const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const boot=vm.runInNewContext(html.slice(html.indexOf("function resetInputCodes("),
  html.indexOf("function setupResetLab("))+"\nresetToFirstT3",{_t:s=>s});
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));
for(const ticks of [64,8192,16384]){
  const cpu=boot(rom,ticks);
  const event=cpu.firstT3;
  assert.ok(event,"ROM did not service T3, PC "+cpu.pc.toString(16));
  assert.deepEqual(Array.from(event.route),[0x783,0xa6c,0xa75,0xb18,0xb1a,0x1116,0x1375,0x1e07,0x1ec0,0x1ecd,0x16c,0x16f]);
  assert.equal(event.vector,0x16c);
  assert.equal(event.lastOverflow.before+ticks,event.lastOverflow.after+65536);
  assert.equal(cpu.pc,event.resume);
  assert.equal(event.resume,0x1ed2);
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(cpu.words,16384);
  assert.equal(cpu.read(0x3e),0x9ff6);
  assert.equal(cpu.returns,1);
  const frame=cpu.firstIRQFrame;
  assert.equal(frame.vector,0x1c);
  assert.equal(frame.ssp,0x047f);
  assert.equal(frame.top,0x0477);
  assert.equal(cpu.read(0x0478),frame.psw);
  assert.equal(cpu.read(0x047e),event.resume);
  assert.equal(cpu.read(0),frame.ssp);
  assert.equal(cpu.read(0x1a),0x141b);
  assert.equal(cpu.read(0x18)&0x400,0);
  assert.equal(cpu.m[0x9e]&8,8);
  console.log("PASS RESET → T3 → RTI",ticks,"ticks/instruction, PC",cpu.pc.toString(16));
}

for(const ticks of [20,24,36]){
  const cpu=boot(rom,ticks,true);
  const task=cpu.firstTask;
  assert.ok(task?.completed,"First timer task did not return");
  assert.equal(cpu.firstT3.resume,0x1ed2);
  assert.equal(cpu.returns,1);
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(task.returnPC,0x0cf1);
  assert.equal(cpu.pc,task.returnPC);
  assert.equal(cpu.m[0x9e]&8,0);
  const trace=Array.from(task.trace);
  assert.deepEqual(trace.map(entry=>entry.pc),[
    0x1ed2,0x0c7e,0x0ca3,0x0cba,0x0ce4,0x0cf0,0x3692,0x3695,0x36c8,
    0x36de,0x36e6,0x36ee,0x36f1,0x3944,0x39b8,0x39bb,0x39c0
  ]);
  const at=pc=>trace.find(entry=>entry.pc===pc);
  assert.equal(at(0x1ed2).flag,8);
  assert.equal(at(0x3695).flag,8);
  assert.equal(at(0x36c8).flag,0);
  assert.equal(at(0x39b8).t3Gate,0);
  assert.equal(at(0x39bb).irq&0x0200,0);
  assert.equal(at(0x39c0).requests&0x18,0);
  assert.equal(at(0x39c0).phase,at(0x36c8).phase);
  console.log("PASS first ROM task",ticks,"ticks/instruction",
    "1ED2 → 0CF0 → 3695 (009E.3=1) → 36C8 (009E.3=0) → 39C0 → 0CF1");
}

const runSlowTasks=vm.runInNewContext(html.slice(html.indexOf("function resetInputCodes("),
  html.indexOf("function setupResetLab("))+"\nresetToSlowTasks",{_t:s=>s});
const advanceTimer16=vm.runInNewContext(html.slice(html.indexOf("function advanceTimer16("),
  html.indexOf("function resetLab("))+"\nadvanceTimer16");
const wrap=advanceTimer16(0xfffe,4,1);
assert.equal(wrap.counter,2);
assert.equal(wrap.overflow,true);
assert.equal(wrap.matched,true);
assert.equal(advanceTimer16(12,1,12).matched,false);
assert.equal(advanceTimer16(12,65536,12).matched,true);
const divided=runSlowTasks(rom,20,0,2);
assert.equal(divided.m[0xd4],0x63);
assert.equal(divided.slowTasks.compare.control,0xf0);
assert.equal(divided.slowTasks.compare.counter,divided.slowTasks.compare.compare);
assert.ok(divided.slowTasks.task10.completed&&divided.slowTasks.task200.completed);
const cpu=runSlowTasks(rom);
const slow=cpu.slowTasks;
assert.ok(divided.slowTasks.compare.step>slow.compare.step);
assert.ok(slow.task10?.completed&&slow.task200?.completed);
assert.equal(cpu.m[0xd4],0x63);
assert.equal(cpu.firstT3.resume,0x1ed2);
assert.equal(cpu.returns,2);
const at=pc=> {
  const entry=slow.trace.find(entry=>entry.pc===pc);
  assert.ok(entry,"Missing PC "+pc.toString(16));
  return entry;
};
assert.equal(slow.compare.control,0xf0);
assert.equal(slow.compare.counter,0);
assert.equal(slow.compare.compare,0);
assert.ok(slow.compare.step<at(0x1ec0).step);
assert.equal(at(0x39bb).irq&0x0200,0x0200);
assert.equal(at(0x39bb).ie&0x0200,0);
assert.equal(at(0x39bb).gate,0);
assert.equal(at(0x39c4).gate,4);
assert.equal(at(0x39c9).phase,0);
assert.equal(at(0x39d7).phase,200);
assert.equal(at(0x39d7).requests,0x10);
assert.equal(at(0x41cb).requests,0x10);
assert.equal(at(0x41db).ten,at(0x41cb).ten-1);
assert.equal(at(0x42e0).requests,0);
assert.equal(at(0x42f0).slow,at(0x42e0).slow-1);
assert.equal(at(0x42e0).phase,199);
const order=[0x39bb,0x39c1,0x39c9,0x39d7,0x41cb,0x42df,0x42e0,0x436e].map(pc=>at(pc).step);
assert.ok(order.every((step,i)=>i===0||step>order[i-1]));
assert.equal(slow.task10.returnPC,0x0d37);
assert.equal(slow.task200.returnPC,0x1054);
assert.equal(cpu.pc,slow.task200.returnPC);
console.log("PASS RESET → T3 → IRQH.1 poll → task 10 → task 200 (both returned)");

for(const [rate,limit] of [[19,200],[20,200],[20,201]]){
  const cpu=runSlowTasks(rom,rate,limit);
  const cycle=cpu.t3Cycle;
  const eventsFor=(entries,task)=>Array.from(entries.filter(entry=>entry.task===task),entry=>entry.event);
  const expected10=Array.from({length:Math.ceil(limit/10)},(_,i)=>1+10*i);
  const expected200=limit===200?[1]:[1,201];
  assert.equal(cpu.m[0xd4],0x63);
  assert.equal(cpu.firstT3.resume,0x1ed2);
  assert.equal(cycle.beforeFirstRTI,1);
  assert.equal(cycle.overflows,limit);
  assert.equal(cycle.coalesced,0);
  assert.equal(cpu.returns,limit);
  assert.deepEqual(Array.from(cycle.services,entry=>entry.event),Array.from({length:limit},(_,i)=>i+1));
  assert.deepEqual(Array.from(cycle.services,entry=>entry.phase),Array.from({length:limit},(_,i)=>i===0?0:201-i));
  assert.deepEqual(eventsFor(cycle.requests,10),expected10);
  assert.deepEqual(eventsFor(cycle.requests,200),expected200);
  assert.deepEqual(eventsFor(cycle.tasks,10),expected10);
  assert.deepEqual(eventsFor(cycle.tasks,200),rate===19?[1]:limit===200?[2]:[2,201]);
  assert.ok(cycle.tasks.every(task=>Number.isInteger(task.returnPC)));
  assert.equal(cpu.m[0x235]&0x18,0);
  assert.equal(cpu.m[0x9e]&8,0);
  assert.equal(cpu.read(0x18)&0x0400,0);
  assert.equal(cpu.m[0x2f9],limit===200?1:200);
  console.log("PASS ROM cold start",rate,"ticks/instruction,",limit,"T3,",
    expected10.length,"task 10 runs,",expected200.length,"task 200 runs");
}
