const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const html=fs.readFileSync(__dirname+"/../index.html","utf8");
const boot=vm.runInNewContext(html.slice(html.indexOf("function resetInputCodes("),html.indexOf("function setupResetLab("))+"\nresetLab",{_t:(s,...a)=>s.replace(/\{(\d+)\}/g,(m,i)=>String(a[i]))});

let n=0;
for(const f of fs.readdirSync(testRomDir).filter(f=>/13.*\.bin$/i.test(f))){
 const b=fs.readFileSync(testRomDir+"/"+f), c=boot(b),m=c.m;
 // P13-G00 (HondaOLD archive) codes only variant 20 in 0x6D56: the stock P13 input codes read FF there, 0x0FAD stores reset code 0x56
 if(f==="P13-G00.bin"){assert.equal(c.pc,0x758);assert.equal(m[0xd4],0x56);console.log(f,"reset 0x56, no variant for the stock input codes");n++;continue;}
 const inputCodes=()=>Array.from(m.slice(0x3d0,0x3e0));
 assert.equal(c.pc,0x1116);assert.equal(c.checked,509);assert.equal(c.words,16384);
 assert.equal(m[0x300],0x5a);
 for(const addr of [0x304,0x308,0x30c])assert.equal(c.read(addr),0x8000);
 for(const addr of [0x316,0x31c,0x322,0x328])assert.equal(c.read(addr),0xffff);
 assert.equal(c.read(0x172),0x0bb3);assert.equal(m[0x2e2],50);
 assert.equal(c.read(0x16c),b.readUInt16LE(0xc21));
 assert.equal(c.read(0x16a),b.readUInt16LE(0xc26));
 assert.equal(m[0x2ed],b[0xc3d]);
 assert.deepEqual(Array.from(m.slice(0x1a0,0x1ab)),Array.from(b.slice(0x576f,0x577a)));
 assert.equal(c.samples,8);assert.deepEqual(Array.from(m.slice(0x3d0,0x3e0)),inputCodes());
 assert.equal(c.read(0),0x47f);assert.equal(c.read(0x1a),0);assert.equal(m[0x25],111);
 assert.equal(c.advance(65535),0);assert.equal(c.advance(1),2);
 assert.equal(m[0xf7],1);assert.equal(m[0xf6],1);
 m[0x9e]|=2;c.advance(65536);assert.equal(m[0xf7],1);assert.equal(m[0xf6],2);
 assert.equal(c.service(),true);assert.equal(c.service(),false);
 assert.equal(m[0x2f9],199);assert.equal(c.pc,0x1116);
 m[0x1ef]=2;m[0x1e1]=3;m[0x1dc]=2;
 c.run(199);assert.equal(c.ten,20);assert.equal(c.slow,1);
 assert.equal(m[0x1ef],0);assert.equal(m[0x1e1],0);assert.equal(m[0x1dc],1);
 assert.equal(m[0x2f9],200);assert.equal(c.returns,402);
 assert.equal(c.sum,0);
 c.enable(0);c.advance(65536,2);c.advance(65536,2);
 assert.equal(c.pending,2);assert.equal(c.returns,402);
 c.enable(1);assert.equal(c.service(),false);
 c.enable(3);assert.equal(c.returns,403);assert.equal(c.service(),true);
 assert.equal(m[0x2f9],199);
 m[0x22e]=0;c.advance(65536,2);c.service();assert.equal(m[0x2f9],198);
 const adc=boot(b,inputCodes().map((v,i)=>i===1||i===9?v:120+i));
 assert.deepEqual(Array.from(adc.m.slice(0x3d0,0x3e0)),inputCodes().map((v,i)=>i===1||i===9?v:120+i));
 for(const v of [101,102,153,154,255]){
   const input=inputCodes();input[11]=v;
   const x=boot(b,input),ok=v>=102&&v<=153;
   assert.equal(x.pc,ok?0x1116:0x758);assert.equal(x.m[0xd4],ok?0x63:76);
 }
 assert.deepEqual(Array.from(m.slice(0x78,0x7c)),[32,32,128,128]);
 assert.equal(m[0x7e],32);
 const low=inputCodes();low[15]=127;
 const pwm=boot(b,low);
 assert.deepEqual(Array.from(pwm.m.slice(0x78,0x7c)),[4,4,133,129]);
 assert.equal(pwm.m[0xa0]&128,0);
 for(const vector of [0x94,0x95]){
   const variant=Buffer.from(b);variant[0x7ff1]=0;variant[0x7ff3]=0;variant[0x20]=vector;
   const x=boot(variant);
   assert.equal(x.pc,vector===0x94?0x1116:0x758);
   assert.equal(x.m[0x7b],0xa1);
   assert.equal(x.m[0xd4],vector===0x94?0x63:0x52);
 }
 for(const [irq,status,ok] of [[true,0,true],[true,5,true],[true,6,false],[false,0,false],[true,256,false]]){
   const x=boot(b,undefined,{irq,status});
   assert.equal(x.pc,ok?0x1116:0x758);
   assert.equal(x.m[0xd4],ok?0x63:0x53);
   assert.equal(x.read(0x18)&16,0);
 }
 assert.equal(c.adcSelfTest.completed,2);
 for(const [mode,polls,first,second] of [["first",8,3,7],["second",14,65535,7]]){
   const x=boot(b,undefined,undefined,mode);
   assert.equal(x.pc,0x758);assert.equal(x.m[0xd4],0x54);
   assert.equal(x.adcSelfTest.polls,polls);
   assert.equal(x.read(0x62),first);assert.equal(x.read(0x64),second);
 }
 assert.deepEqual(Array.from(c.serialTimers),[65535,65535,65535,65535]);
 const stalled=boot(b,undefined,undefined,undefined,false);
 assert.equal(stalled.pc,0x758);assert.equal(stalled.m[0xd4],0x55);
 assert.deepEqual(Array.from(stalled.serialTimers),[4,4,4,4]);
 assert.equal(c.read(0x3e),0x9ff6);
 assert.equal(m[0x224],0);assert.equal(m[0x227],0);
 const inputs=boot(b,undefined,undefined,undefined,true,[255,255]);
 for(const [addr,value] of [[0x224,0x3d],[0x124,0x3d],[0x227,0xcf],[0x125,0xcf]])
   assert.equal(inputs.m[addr],value);
 for(const [fault,code] of [["stack",0x46],["port",0x4e],["pwm",0x4e]]){
   const x=boot(b,undefined,undefined,undefined,true,[0xc2,0x30],fault);
   assert.equal(x.pc,0x758);assert.equal(x.m[0xd4],code);
 }
 assert.equal(c.read(0),0x47f);
 assert.equal(c.read(2),0x41);
 const matrixIndex=b[0x6d59]!==255?3:17;
 const profile=b[0x6d56+matrixIndex]&63;
 const row=0x6cff+4*profile;
 assert.equal(m[0x3a9],profile);
 assert.equal(m[0x21f]&0x2f,b[row+1]&0x2f);
 assert.equal(m[0x221]&7,b[row+3]&7);
 for(const a of [0x11f,0x120,0x121])assert.equal(m[a],m[a+0x100]);
 const unmapped=boot(b,Array(16).fill(128));
 assert.equal(unmapped.pc,0x758);assert.equal(unmapped.m[0xd4],0x56);
 assert.equal(m[0x216]&1,1);
 assert.equal(c.read(0x37c),0xffff);
 assert.equal(c.read(0x62),0);
 assert.equal(c.read(0x64),1);
 assert.equal(m[0x9f]&16,16);
 const bad=Buffer.from(b);bad[0x6000]^=1;
 const fail=boot(bad);assert.equal(fail.pc,0x758);assert.equal(fail.m[0xd4],75);
 assert.throws(()=>fail.run(1));
 assert.equal(fail.sum,bad.reduce((n,x)=>(n+x)&255,0));
 bad[0x9db]=0xcb;assert.equal(boot(bad).pc,0x1116);
 bad[0x16c]^=1;assert.throws(()=>boot(bad));bad[0x16c]^=1;
 bad[0]=bad[1]=255;assert.throws(()=>boot(bad));
 console.log(f,c.steps);n++;
}
assert.equal(n,14);
