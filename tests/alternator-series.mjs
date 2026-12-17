import {fileURLToPath} from "node:url";
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';

const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
function block(from,to){
  const i=html.indexOf(from),j=html.indexOf(to,i+1);
  assert(i>=0&&j>i);
  return html.slice(i,j);
}
const {run,start,defaults}=vm.runInNewContext(
  block('function dtcCurve(','function dtcEffects(')+
  block('function bootCurve(','function bootRun(')+
  block('// P13 charging','function setupAlternator(')+
  '({run:altRun,start:altStart,defaults:ALT_DEFAULT})',
  {rd:(b,a,w)=>w===2?b.readUInt16LE(a):b[a],_t:(s,...a)=>s.replace(/\{(\d+)\}/g,(m,i)=>String(a[i]))});
const dir=process.argv[2] || fileURLToPath(new URL("../../ROM/", import.meta.url)),files=fs.readdirSync(dir).filter(n=>/13.*\.bin$/i.test(n)).sort();
assert.equal(files.length,12);
console.log('rom,series,step,eld,adc6,DD_before,DD_after,request,234.7,235.1,225.2,225.3,286,26A,target,258,284,298,2EA,2CD');
for(const name of files){
  const b=fs.readFileSync(path.join(dir,name));
  const sample=(x={},s=start(),tick=false)=>run(b,s,{...defaults,...x},1,tick);
  const high=sample({service:true,rpm:0,adc:255});
  assert.equal(high.target,1367);
  assert.equal(high.m[0x258],128);
  const s=start();
  s[0x2cd]=1;
  assert.equal(sample({},s,true).m[0x235]&2,2);
  assert.equal(sample({},s,false).m[0x235]&2,0);
  assert.equal(sample({cruise:true}).m[0x225]&4,4);
  const load={eld:40,adc:200};
  for(const [series,steps] of Object.entries({
    load:[{},load,load,{eld:160,adc:70},{}],
    ac:[{},...Array(9).fill({ac:true})],
    brake:Array(5).fill({vss:50,rpm:120,cut:true}),
    sensor:[{eld:255},{eld:255,batt:94},{eld:255,code20:true}]
  })){
    let m=start();
    for(const [i,options] of steps.entries()){
      const x={...defaults,...options},t=sample(x,m);
      m=t.m;
      console.log([name,series,i+1,x.eld,x.adc,t.old,m[0xdd],+t.request,
        m[0x234]>>7,m[0x235]>>1&1,m[0x225]>>2&1,m[0x225]>>3&1,
        m[0x286],m[0x26a],t.target,m[0x258],m[0x284],m[0x298],m[0x2ea],m[0x2cd]].join(','));
    }
  }
}
