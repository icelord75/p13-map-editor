// okiSlice: LC and LCB read ROM without changing DD, as in the main interpreter (resetLab).
// LC with DD = 0 loads ACCL and ACCH; LCB with DD = 1 replaces only ACCL.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const okiSlice=vm.runInNewContext(helper("rd")+html.slice(html.indexOf("function okiSlice("),html.indexOf("function okiOxygen("))+
  "\nokiSlice",{_t:s=>s});
function run(code,data){
  const b=new Uint8Array(0x200);
  b.set(data,0x10);b.set(code,0x100);
  return okiSlice(b,new Uint8Array(0x400),0x100,0x100+code.length,0x200);
}
const DP=[0x62,0x10,0x00],SRL=[0x63];
// L A,#1234h (DD = 1); MOV DP,#0010h; LCB A,[DP]; SRL A -> word 1256h >> 1.
assert.equal(run([0x67,0x34,0x12,...DP,0x92,0xaa,...SRL],[0x56]).a,0x092b);
// LB A,#12h (DD = 0); MOV DP,#0010h; LC A,[DP] (BEEFh); SRL A stays a byte operation: EFh >> 1.
assert.equal(run([0x77,0x12,...DP,0x92,0xa8,...SRL],[0xef,0xbe]).a,0x77);
// LC A,disp[DP] and LCB A,disp[DP] (A9/AB) behave the same.
assert.equal(run([0x77,0x12,0x62,0x0e,0x00,0x92,0xa9,0x02,0x00,...SRL],[0xef,0xbe]).a,0x77);
assert.equal(run([0x67,0x34,0x12,0x62,0x0e,0x00,0x92,0xab,0x02,0x00,...SRL],[0x56]).a,0x092b);
console.log("PASS okiSlice LC/LCB keep DD");
