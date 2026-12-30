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
const {step,start,defaults,cfg}=vm.runInNewContext(
  block('function rpmB(','}')+'}\n'+block('function dtcCurve(','function dtcEffects(')+
  block('function bootCurve(','function bootRun(')+block('// P13 charging','function setupAlternator(')+
  '({step:idleLoadStep,start:altStart,defaults:ALT_DEFAULT,cfg:idleConfig})',
  {rd:(b,a,w)=>w===2?b.readUInt16LE(a):b[a],_t:(s,...a)=>s.replace(/\{(\d+)\}/g,(m,i)=>String(a[i]))});
const dir=process.argv[2] || fileURLToPath(new URL("../../ROM/", import.meta.url)),files=fs.readdirSync(dir).filter(n=>/13.*\.bin$/i.test(n)).sort();
assert.equal(files.length,14);
console.log('rom,step,ac,ps,eld,2F7,2F8,clutch,244_signed,24A,284,26A,252,254,29F,23C,26E');
for(const name of files){
  const b=fs.readFileSync(path.join(dir,name)),before=Buffer.from(b);
  const run=(x={},m=start(),tick=1)=>step(b,m,{...defaults,...x},tick);
  const us=/ORG50751|SKU85005|13_xs|P13-Q00|P13-G00/i.test(name),e6=name.includes('J51');  // Q00, G00: HondaOLD archive, USDM A/C idle steps
  for(let v=0;v<256;v++){
    assert.equal(cfg(b,v).psMode,(v>=32&&v<=95)||(v>=160&&v<=223));
    assert.equal(cfg(b,v).auto,v>=96);
  }
  for(const strap of [0,32]){
    let m=start();
    for(let i=0;i<6;i++){
      m=run({strap,ps:true},m).m;
      assert.equal(m[0x24a],i<(strap?2:4)?(strap?8192:1024):512);
    }
    m=run({strap,inhibitPs:true},m).m;
    assert.equal(run({ps:true,strap},m).m[0x24a],0);
    assert.equal(run({ps:true,strap},run({strap},m).m).m[0x24a],strap?8192:1024);
  }
  const idle=run().m;
  assert.equal(run({ps:true,ect:209},idle).m[0x24a],0);
  assert.equal(run({ps:true,ect:208},idle).m[0x24a],1024);
  assert.equal(run({at:true,park:true},idle).m[0x240],0);
  assert(run({at:true},idle).m[0x240]>0);
  const ac={ac:true};
  assert(!run({...ac,throttle:154},idle).block);
  const cut=run({...ac,throttle:155},idle);
  assert(cut.block);
  assert(run({...ac,throttle:52},cut.m).block);
  assert(!run({...ac,throttle:51},cut.m).block);
  assert(run({...ac,vss:131,ect:20,rpm:209},idle).block);
  assert(!run({...ac,vss:131,ect:21,rpm:209},idle).block);
  let m=idle;
  for(let i=1;i<=6;i++){
    const t=run(ac,m);
    m=t.m;
    assert.equal(m[0x225]&1,+(i>=(us?5:4)));
    assert.equal(m[0x248],Math.max(0,(us?3072:e6?768:512)-i*(us?768:e6?96:64)));
  }
  assert.equal(run({early:true},m).m[0x225]&1,0);
  const frozen=run({},m,0);
  assert.equal(frozen.m[0x2f8],us?40:30);
  for(let i=0;i<22;i++){
    const t=run({},m);m=t.m;
    assert.equal(t.acTerm,Math.min(0,-(us?896:640)+i*(us?48:32)));
    assert.equal(m[0x225]&1,+(i<(us?3:2)));
  }
  const edge=run({strap:32,rpm:0}).m;
  edge[0x254]=7600;edge[0x29f]=135;
  const hi=run({strap:32,ps:true,ac:true,eld:40,rpm:0,adc:255},edge);
  assert.equal(hi.m[0x23c],16384);
  assert(hi.rollback);
  assert.equal(hi.m[0x254],hi.m[0x256]);
  assert.equal(hi.m[0x29f],hi.m[0x2a0]);
  m=start();
  for(let i=0;i<16;i++){
    const x={ac:i>=2&&i<10,ps:i>=4&&i<9,eld:i>=1&&i<12?40:160};
    const prior=m.slice(),t=run(x,m);
    assert.deepEqual(m,prior);
    m=t.m;
    const sum=m[0x252]+t.acTerm+m[0x24a]+m[0x284]+m[0x26a];
    assert.equal(m[0x23c],Math.min(16384,Math.max(0,sum)));
    console.log([name,i+1,+x.ac,+x.ps,x.eld,m[0x2f7],m[0x2f8],m[0x225]&1,t.acTerm,
      m[0x24a],m[0x284],m[0x26a],m[0x252],m[0x254],m[0x29f],m[0x23c],m[0x26e]].join(','));
  }
  assert.deepEqual(b,before);
}
