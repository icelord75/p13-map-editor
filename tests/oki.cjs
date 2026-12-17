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
      const b=S.cur,m=altStart();
      const check=(v,t)=>{if(!v)throw Error(S.name+" "+t)};
      check(benchKnown(b),"signature");
      for(let r=0;r<256;r++){
        m[0x179]=r;
        const t=okiSlice(b,m,0x35b4,0x35ba,0x100);
        let p=0x56b6;
        while(p<0x56c0&&r<b[p+2])p+=2;
        check(t.trace.includes(0x439e)&&t.a===dtcCurve(b,p,r),"curve "+r);
        for(const old of [0,1]){
          m[0x22a]=old*2;m[0x218]=32;m[0x289]=r;m[0xd9]=0;
          const h=okiSlice(b,m,0x1512,0x152f,0x200,0x155d);
          check((h.pc===0x152f)===(r>b[old?0x1513:0x1518]),"fast "+r);
          m[0x12e]=old*112;m[0xdf]=r;
          okiSlice(b,m,0x358f,0x35b4,0x100);
          check((m[0x12e]&112)===((r>b[old?0x3590:0x3595]?16:0)|(r>b[old?0x359d:0x35a2]?32:0)|(r>b[old?0x35a9:0x35ae]?64:0)),"gates "+r);
        }
      }
      for(const early of [0,1])for(const gas of [0,154,155])for(const hot of [0,1]){
        const ram=altStart();ram[0xff]=early?24:25;ram[0xd9]=hot?20:21;ram[0xdf]=131;ram[0x289]=209;
        ram[0x224]=1;ram[0xab]=gas;ram[0x2da]=1;
        okiSlice(b,ram,0x1aee,0x1b70,0x200);
        const on=+( !early&&!hot&&gas<=154 );
        check((ram[0x225]&1)===on&&(ram[0x215]&4)===on*4,"ac");
      }
      const w=i=>b[i]+256*b[i+1];
      for(const high of [0,2])for(const fault of [0,1,32])for(const speed of [0,65535])
      for(const last of [0,300,65535])for(const fast of [0,1]){
        const v=altStart();
        v[0x21d]=high;v[0x212]=fault;v[0xac]=speed;v[0x289]=fast?255:0;
        v[0x22a]=2;v[0x16a]=v[0x16c]=last;
        const t=okiSlice(b,v,0x1507,0x1586,0x200);
        const base=high&&!fault?0x540b:0x5403;
        const calc=i=>fault===1?w(i):fast?
          Math.min(last+1,65535,w(i)+Math.floor(Math.max(0,speed-w(0x4991))*w(i+2)/65536)):
          Math.max(w(i),last-w(0x4978));
        check(v[0x16a]===calc(base+4)&&v[0x16c]===calc(base),"period "+[high,fault,speed,last,fast,v[0x16a],calc(base+4),t.trace.map(x=>hex(x))]);
      }
      const curve=(p,x)=>{while(x<b[p+2])p+=2;return dtcCurve(b,p,x)};
      for(let x=0;x<256;x++){
        const v=altStart();v[0xd8]=v[0xd9]=v[0xdf]=x;v[0x220]=x&1;
        okiSlice(b,v,0x14e8,0x1507,0x200);
        check(v[0x16e]===curve(x&1?0x53a5:0x5397,x)&&v[0x16f]===curve(x&1?0x53c1:0x53b3,x),"ECT");
        const a=okiSlice(b,v,0x1620,0x1633,0x200).a;
        check(v[0x280]===curve(0x580d,x)+256*curve(0x5803,x)&&a===dtcCurve(b,0x6a4b,x),"IAT");
        check(okiSlice(b,v,0x16e1,0x16f0,0x200).a===dtcCurve(b,x<15?0x523f:0x5243,x),"O2");
        okiSlice(b,v,0x3824,0x3834,0x200);
        check(v[0x2ba]===curve(0x50fa,x)&&v[0x2bc]===curve(0x5102,x),"AT");
      }
      const bad=b.slice();bad[0x439e]=255;check(!benchKnown(bad),"unknown code");
      let stopped=false;
      try{okiSlice(bad,m,0x35b4,0x35ba,0x100)}catch(e){stopped=e.message.includes("439E")}
      check(stopped,"stop");
    });
    count++;
  }
  assert.equal(count,12);assert.deepEqual(errors,[]);console.log("PASS OKI",count);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
