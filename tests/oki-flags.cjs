// okiSlice follows the MSM66K rules of oki66k-tools (src/66207.op, ghidra/tools/gen_sleigh.py):
// shifts, SWAP and XCHG leave Z alone; INC of a pointer sets Z; MULB, MUL and DIV keep DD;
// DIV clears C for a non-zero divisor and gives the remainder in er1; SUB A,off and CMP A,erN follow DD.
// Z is observed with JEQ +1 over INCB r6: r6 = 0 means Z was set.
// Run: node tests/oki-flags.cjs
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict");
const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
const helper=name=>{const i=html.indexOf("function "+name+"("),e=html.indexOf("\n",i);
  return html.slice(i,html[e-1]==="}"?e+1:html.indexOf("\n}\n",i)+3);};
const okiSlice=vm.runInNewContext(helper("rd")+html.slice(html.indexOf("function okiSlice("),html.indexOf("function okiOxygen("))+
  "\nokiSlice",{_t:s=>s});
function run(code,ram={}){
  const b=new Uint8Array(0x200),m=new Uint16Array(0x400);
  b.set(code,0x100);for(const [a,v] of Object.entries(ram))m[a]=v;
  return okiSlice(b,m,0x100,0x100+code.length,0x200);
}
const ifZ=[0xc9,0x01,0xae];   // JEQ +1; INCB r6
let checks=0;
// LB A,#1; SRLB A: A = 0, C = 1, Z stays clear.
let s=run([0x77,0x01,0x63,...ifZ]);assert.deepEqual([s.a,s.c,s.r6],[0,1,1],"SRLB leaves Z");checks++;
// L A,#8000h; SLL A: A = 0, C = 1, Z stays clear.
s=run([0x67,0x00,0x80,0x53,...ifZ]);assert.deepEqual([s.a,s.c,s.r6],[0,1,1],"SLL leaves Z");checks++;
// CLRB A (Z = 1); MOVB r0,#5; XCHGB A,r0: A = 5, Z stays set.
s=run([0xfa,0x98,0x05,0x20,0x10,...ifZ]);assert.deepEqual([s.a,s.r6],[5,0],"XCHGB leaves Z");checks++;
// MOV X1,#FFFFh; LB A,#1 (Z = 0); INC X1: X1 = 0 and Z = 1.
s=run([0x60,0xff,0xff,0x77,0x01,0x70,...ifZ]);assert.deepEqual([s.x1,s.r6],[0,0],"INC X1 sets Z");checks++;
// LB A,#12h; SWAPB: nibbles, not bytes.
s=run([0x77,0x12,0x83]);assert.equal(s.a,0x21,"SWAPB");checks++;
// LB A,#10h; MOVB r0,#20h; MULB (0200h, DD stays 0); SRLB A works on AL = 00h; LB A,ACCH = 02h.
s=run([0x77,0x10,0x98,0x20,0xa2,0x34,0x63,0xf5,0x07]);assert.equal(s.a,2,"MULB keeps DD");checks++;
// The same product through MOV er0,A at DD = 0 (3124 MULB; 3126 MOV er0,A), then L A,er0.
s=run([0x77,0x10,0x98,0x20,0xa2,0x34,0x44,0x8a,0x34]);assert.equal(s.a,0x200,"MOV er0,A takes ACCH");checks++;
// MOV er2,#3; MOV er0,#0; L A,#10; SC; DIV: A = 3, er1 = 1, C = 0.
s=run([0x46,0x98,0x03,0x00,0x44,0x98,0x00,0x00,0x67,0x0a,0x00,0x85,0x90,0x37]);
assert.deepEqual([s.a,s.er1,s.c],[3,1,0],"DIV: quotient, remainder, C");checks++;
// L A,#1234h; SUB A,off(10h) with the word 0234h: 1000h, still a word.
s=run([0x67,0x34,0x12,0xa7,0x10,0x63],{0x210:0x0234});assert.equal(s.a,0x0800,"SUB A,off follows DD");checks++;
// LB A,#5; XCHGB A,r2; LB A,#5; CMPB A,r2: equal (a byte compare with r2, not with er2).
s=run([0x77,0x05,0x22,0x10,0x77,0x05,0x4a,...ifZ]);assert.equal(s.r6,0,"CMPB A,r2");checks++;
console.log("PASS okiSlice flags and DD:",checks,"checks");
