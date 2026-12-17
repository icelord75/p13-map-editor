const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require("playwright-core");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  p.setDefaultTimeout(4500);
  let count=0;
  for(const name of fs.readdirSync(testRomDir).filter(n=>/13.*\.bin$/i.test(n))){
    await p.setInputFiles("#fileIn",path.join(testRomDir,name));
    await p.waitForFunction(n=>S.name===n,name);
    await p.evaluate(()=>{
      const b=S.cur, check=(ok,msg)=>{if(!ok)throw Error(S.name+" "+msg)};
      for(const bank of [0x302,0x306,0x30a])for(const ect of [20,46])for(const target of [29491,36045]){
        const t=dynLearn(b,{bank,ect,iat:100,initial:32768,low:65530,target,n:3});
        let v=32768*65536+65530;
        for(let i=0;i<3;i++)v+=(target-Math.floor(v/65536))*t.k;
        check(t.trace.includes(0x44fa)&&t.low===(v&65535)&&t.hi===Math.floor(v/65536),"bank "+bank);
      }
      for(const rpm of [0,15,40,75,180,245]){
        const prev=idleLoadStep(b,altStart(),{...ALT_DEFAULT,rpm:40}).m;
        const t=idleLoadStep(b,prev,{...ALT_DEFAULT,rpm}),m=t.m;
        check(t.pidTrace.includes(0x3fbe)&&t.pidTrace.includes(0x407b)&&t.pidTrace.includes(0x41b2),"PID path");
        check(m[0x24c]===(Math.trunc(t.err*b[t.gain]/256)&65535),"P");
        check(m[0x24e]===(t.err*b[t.gain+1]>>8&65535)&&m[0x2a1]===(t.err*b[t.gain+1]&255),"I "+rpm);
        check(m[0x250]===(Math.trunc((m[0xae]-prev[0xae])*b[t.gain+2]/256)&65535),"D");
      }
      const m=altStart();m[0xd8]=100;m[0xd9]=20;m[0xe0]=249;m[0x179]=50;m[0x117]=1;m[0x196]=10;
      m[0x160]=m[0x304]=m[0x308]=m[0x30c]=32768;
      const edge=b[0x3042];
      const tick=o=>{m[0xda]=o;return okiOxygen(b,m,true)};
      tick(edge);const up=tick(edge+1);
      check(up.includes(0x471a)&&up.includes(0x479b)&&m[0x160]<32768,"rich "+[m[0x160],m[0x12f],up.map(a=>hex(a))]);
      const down=tick(edge);
      check(down.includes(0x477f)&&down.includes(0x44fa)&&(m[0x12f]&12)===4,"lean");
      check(tick(edge).includes(0x4821),"timer");
    });
    count++;
  }
  assert.equal(count,12);assert.deepEqual(errors,[]);console.log("PASS feedback",count);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
