// r0…r7 are RAM bytes at LRB × 8 (LRB = 0041h: 0208…020F), a separate set for every LRB.
// 1. INCB r7 at 1D6E (the DTC timer loop of the background task) changes RAM 020F.
// 2. An interrupt taken while LRB = 0041h returns to the same eight bytes: before, all tasks shared
//    one array and a handler spoiled the registers of the background loop.
// Run: node tests/reset-registers.cjs ../ROM   (about 10 s)
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const physics=html.slice(html.indexOf("const transmissions="),html.indexOf("function carStep("));
let cpuCode=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
const anchor="const at=s.pc,op=next(),dp=read(0x84);";
assert.equal(cpuCode.split(anchor).length,2);
cpuCode=cpuCode.replace(anchor,"if(globalThis.__step)globalThis.__step(s.pc,m);"+anchor);
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const ctx={_t:s=>s};
const run=vm.runInNewContext("var VBAT_DIV="+/const VBAT_DIV=([0-9.]+);/.exec(html)[1]+";\n"+helper("ectRaw")+helper("mapRawKpa")+helper("kpaMapRaw")+helper("benchAir")+physics+cpuCode+"\nresetDriveEngine",ctx);
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));
const word=(m,i)=>m[i]|m[i+1]<<8;
const vectors=new Set(Array.from({length:16},(_,i)=>8+2*i).map(v=>rom[v]|rom[v+1]<<8));   // interrupt vectors 0008…0026
let before=null,increments=0,returns=0,chained=0,rti=false;const frames=[];
ctx.__step=(pc,m)=>{
  if(before!==null){assert.equal(m[0x20f],(before+1)&255,"INCB r7 → 020F");increments++;before=null;}
  if(pc===0x1d6e&&word(m,2)===0x41)before=m[0x20f];
  // The instruction after RTI: back in the interrupted task.
  if(rti){
    rti=false;
    // A pending request can be taken right after RTI (01E7 SB IRQ.1; RTI; 01EB isr_crank): then the next
    // instruction is a handler entry with the same return address, and the registers are checked on its RTI.
    const frame=frames.pop();
    assert.ok(frame,"RTI without an interrupt entry");
    if(pc!==frame.ret){assert.ok(vectors.has(pc),"RTI to "+pc.toString(16));chained++;}
    else if(frame.lrb===0x41){
      assert.equal(word(m,2),0x41,"LRB after RTI");
      assert.deepEqual(Array.from(m.subarray(0x208,0x210)),frame.bank,"registers after the interrupt at "+pc.toString(16));
      returns++;
    }
  }
  // Interrupt entry pushed PC, A, LRB, PSW: the return address is at SSP + 8, the LRB at SSP + 4.
  if(vectors.has(pc)){
    const ssp=word(m,0);
    frames.push({ret:word(m,(ssp+8)&0xfffe),lrb:word(m,(ssp+4)&0xfffe),bank:Array.from(m.subarray(0x208,0x210))});
  }
  if(rom[pc]===0x02)rti=true;
};
run(rom,{edges:300});
assert.ok(increments>=8,"the DTC timer loop ran: "+increments);
assert.ok(returns>=300,"interrupts returned to the background task: "+returns);
assert.ok(frames.length<=1,"unmatched interrupt entries: "+frames.length);
console.log("PASS r0…r7 in the RAM of their LRB:",increments,"INCB r7 at 1D6E seen in 020F,",returns,"interrupt returns with the registers intact,",chained,"chained entries");
