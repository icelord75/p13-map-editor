import {fileURLToPath} from "node:url";
// node tests/cylinder-phases.mjs ../ROM > /tmp/phases.csv
// Reference: one opportunity per 12-index window. A released latch stays
// closed until the next window. Windows start six indices apart.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
const html=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
function block(start,end){
 const a=html.indexOf(start),z=html.indexOf(end,a);
 assert(a>=0&&z>a);
 return html.slice(a,z);
}
const {cycle,defaults}=vm.runInNewContext(block("function dtcCurve(","function dtcEffects(")+
 block("// ISR experiment.","function setupCylinders(")+";({cycle:cylCycle,defaults:CYL_DEFAULT})",{_t:(s,...a)=>s.replace(/\{(\d+)\}/g,(m,i)=>String(a[i]))});
const dir=process.argv[2] || fileURLToPath(new URL("../../ROM/", import.meta.url));
const files=fs.readdirSync(dir).filter(f=>/13.*\.bin$/i.test(f));
assert.equal(files.length,12);
const patterns=[];
for(let oldPhase=0;oldPhase<12;oldPhase++){
 for(let phase=0;phase<12;phase++){
  for(let change=0;change<24;change++){
   const mask=new Array(24).fill(0);
   for(let ch=0;ch<4;ch++){
    for(const start of [6*ch-8,6*ch+16]){
     const tooth=start+oldPhase<change?start+oldPhase:Math.max(change,start+phase);
     if(tooth>=0&&tooth<24)mask[tooth]|=1<<ch;
    }
   }
   patterns.push({oldPhase,phase,change,mask});
  }
 }
}
console.log("rom,feedback_70F0,crank_base,tcs_decay,low_vac_hot,windows,writes2,writes3,writes4,writes5,writes6,multi_channel");
for(const file of files){
 const b=fs.readFileSync(path.join(dir,file)),hist=[0,0,0,0,0];let multi=0;
 for(const p of patterns){
  const rows=cycle(b,{...defaults,...p});
  let n=0,double=false;
  for(const t of rows){
   assert.equal(t.mask,p.mask[t.i],file+" CKP "+t.i);
   assert.equal(t.writes.reduce((mask,w)=>mask|(1<<w.ch),0),t.mask);
   n+=t.writes.length;
   double||=t.writes.length>1;
  }
  assert(n>=2&&n<=6);hist[n-2]++;multi+=+double;
 }
 console.log([file,+(b[0x522]===3),b[0x3447],b.readUInt16LE(0x554),b[0x51ab],patterns.length,...hist,multi].join(","));
}
