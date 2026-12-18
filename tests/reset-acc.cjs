// The ROM writes the accumulator through its data address (SFR 06/07 = ACC/ACCH) in the idle loop
// limits 3FED…403A: CLR A; MOVB ACCH,#52h; MUL gives base x 0.64, MOVB ACCH,#80h/#99h; MUL gives
// base x 1.0/1.2 (the integral 0254 limits). The interpreter must see such a write in A.
// Run: node tests/reset-acc.cjs ../ROM   (about 10 s)
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const physics=html.slice(html.indexOf("const transmissions="),html.indexOf("function carStep("));
let cpuCode=html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("));
// Watch the state at the start of every instruction (= after the previous one).
const anchor="const at=s.pc,op=next(),dp=read(0x84);";
assert.equal(cpuCode.split(anchor).length,2);
cpuCode=cpuCode.replace(anchor,"if(globalThis.__step)globalThis.__step(s.pc,a,m,wide);"+anchor);
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const ctx={_t:s=>s};
const run=vm.runInNewContext("var VBAT_DIV="+/const VBAT_DIV=([0-9.]+);/.exec(html)[1]+";\n"+helper("ectRaw")+helper("mapRawKpa")+helper("kpaMapRaw")+helper("benchAir")+physics+cpuCode+"\nresetDriveEngine",ctx);
const rom=fs.readFileSync(path.join(testRomDir,"P13.bin"));

// MOVB ACCH,#imm (C5 07 98 imm) at these addresses runs with DD = 1 in P13.bin.
const movAcch={0x3ff1:0x25,0x3ffb:0x52,0x401f:0x80,0x4026:0x99};
const seen={},limits=[];let prev=null;
ctx.__step=(pc,a,m,wide)=>{
  const acc=wide?a:(m[7]<<8)|(a&255);
  if(prev&&movAcch[prev.pc]!==undefined){
    (seen[prev.pc]??=[]).push({before:prev.acc,after:acc,wide:prev.wide});
  }
  // 403A MOV X1,A: A = upper limit = base x k / 0x8000 + 1800h (saturated), base and k by 0216.2
  if(pc===0x403a&&wide){
    const after=!!(m[0x216]&4),base=after?m[0x260]|m[0x261]<<8:m[0x262]|m[0x263]<<8;
    const k=after?0x80:0x99,expect=Math.min(0xffff,Math.floor(base*(k<<8)*2/65536)+0x1800);
    limits.push({a,expect,base,after});
  }
  prev={pc,acc,wide};
};
run(rom,{edges:900,driveInput:()=>({gear:"N",gas:0,brake:0,clutch:1,ac:false})});

for(const pc of [0x3ff1,0x3ffb,0x401f]){
  const list=seen[pc]??[];
  assert.ok(list.length>0,"MOVB ACCH at "+pc.toString(16)+" not reached");
  for(const x of list)
    assert.equal(x.after,(x.before&255)|movAcch[pc]<<8,
      "MOVB ACCH,#"+movAcch[pc].toString(16)+" at "+pc.toString(16)+": A "+x.before.toString(16)+" -> "+x.after.toString(16));
}
assert.ok(limits.length>0);
for(const x of limits)assert.equal(x.a,x.expect,"upper idle limit "+x.a.toString(16)+", expected "+x.expect.toString(16));
const kinds=[...new Set(limits.map(x=>(x.after?"base 0260 x 1.0":"base 0262 x 1.2")+" = "+x.expect.toString(16)+"h"))];
console.log("PASS ACC through its data address: MOVB ACCH at 3FF1/3FFB/401F lands in A;",limits.length,
  "upper limits of the idle integral:",kinds.slice(0,4).join(", "));
