const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const html=fs.readFileSync(__dirname+"/../index.html","utf8");
const boot=vm.runInNewContext(html.slice(html.indexOf("function resetLab("),html.indexOf("function setupResetLab("))+"\nresetLab",{_t:(s,...a)=>s.replace(/\{(\d+)\}/g,(m,i)=>String(a[i]))});
let n=0;
for(const f of fs.readdirSync(process.argv[2]).filter(f=>/13.*\.bin$/i.test(f))){
 const b=fs.readFileSync(process.argv[2]+"/"+f), c=boot(b),m=c.m;
 assert.equal(c.pc,0xa05);assert.equal(c.checked,509);assert.equal(c.words,16384);
 assert.equal(c.samples,8);assert.deepEqual(Array.from(m.slice(0x3d0,0x3e0)),Array(16).fill(128));
 assert.equal(c.read(0),0x47f);assert.equal(c.read(0x1a),0);assert.equal(m[0x25],111);
 assert.equal(c.advance(65535),0);assert.equal(c.advance(1),2);
 assert.equal(m[0xf7],1);assert.equal(m[0xf6],1);
 m[0x9e]|=2;c.advance(65536);assert.equal(m[0xf7],1);assert.equal(m[0xf6],2);
 assert.equal(c.service(),true);assert.equal(c.service(),false);
 assert.equal(m[0x2f9],199);assert.equal(c.pc,0xa05);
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
 const adc=boot(b,Array.from({length:16},(_,i)=>120+i));
 assert.deepEqual(Array.from(adc.m.slice(0x3d0,0x3e0)),Array.from({length:16},(_,i)=>120+i));
 for(const v of [101,102,153,154,255]){
   const input=Array(16).fill(128);input[11]=v;
   const x=boot(b,input),ok=v>=102&&v<=153;
   assert.equal(x.pc,ok?0xa05:0x758);assert.equal(x.m[0xd4],ok?0:76);
 }
 const bad=Buffer.from(b);bad[0x6000]^=1;
 const fail=boot(bad);assert.equal(fail.pc,0x758);assert.equal(fail.m[0xd4],75);
 assert.throws(()=>fail.run(1));
 assert.equal(fail.sum,bad.reduce((n,x)=>(n+x)&255,0));
 bad[0x9db]=0xcb;assert.equal(boot(bad).pc,0xa05);
 bad[0x16c]^=1;assert.throws(()=>boot(bad));bad[0x16c]^=1;
 bad[0]=bad[1]=255;assert.throws(()=>boot(bad));
 console.log(f,c.steps);n++;
}
assert.equal(n,12);
