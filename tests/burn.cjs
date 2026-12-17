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
      const b=S.cur.slice(),sat=(v,max)=>Math.min(max,Math.max(0,v));
      const check=(ok,msg)=>{if(!ok)throw Error(S.name+" "+msg)};
      for(const addr of [0x3332,0x449f,0x26cd,0x46f2,0x4ff0,0x32]){
        b[addr]^=1;check(!benchKnown(b),"signature "+hex(addr));b[addr]^=1;
      }
      for(let x=0;x<256;x++){
        const m=altStart();m[0xdb]=m[0x289]=m[0x135]=x;
        okiSlice(b,m,0x18ae,0x18b6,0x200);
        check(m[0x142]===bootCurve(b,0x52fb,x,7,1),"battery "+[x,m[0x142],bootCurve(b,0x52fb,x,7,1)]);
        okiSlice(b,m,0x2650,0x2658,0x200);
        let a=0x5046;while(x<b[a+2])a+=2;
        check(m[0x2b7]===dtcCurve(b,a,x),"latency "+x);
        for(const k of [0,1,128,255]){
          m[0x2ba]=k;
          okiSlice(b,m,0x234c,0x2375,0x200,-1,null,{a:x});
          check(m[0x2aa]===(k?Math.floor(x*k/256):x),"shift "+[x,k,m[0x2aa]]);
        }
        for(const dp of [0x605a+x%20,0x6082+x%20]){
          const row=okiSlice(b,m,0x490f,0x4932,0x100,-1,null,{dp});
          const val=Math.max(0,Math.floor(b[dp]*x/16)+2*(b[dp+20]-128));
          check(row.a===val,"slope "+[x,dp,row.a,val]);
        }
      }
      const s=Object.assign(carStart(88),{rpm:3000,v:70,ticks:100,mode:"run"});
      const u={gear:"3",gas:.6,brake:0,clutch:0,steer:0,eld:true,compare:b.slice(),corr:-255};
      u.compare[0x52df]=0;
      carStep(b,s,u);
      check(s.fuelTrace.includes(0x33aa)&&s.peer.sparkTrace.includes(0x279d),"live traces");
      check(s.pw[0]>s.peer.pw[0]&&s.pw[1]===s.peer.pw[1],"independent trim");
      check(s.ram[0x282]===s.ram[0x2b6],"manual retard");
      u.corr=255;carStep(b,s,u);
      check(s.ram[0x282]===255,"manual advance");
      b.set([0,64,128,255],0x52df);
      for(const pulse of [0,1,127,12345,65535])for(const k of [0,511,512,513,65535])
      for(const extra of [0,123,40000])for(const trim of [-400,-1,0,320]){
        const m=altStart();m[0x13e]=pulse;m[0x150]=k;m[0x142]=extra;m[0x144]=trim&65535;m[0x11b]=2;
        const res=okiFuel(b,m);
        const body=sat(Math.floor(pulse*k/512),65535),delta=Math.min(32767,extra+trim);
        check(res.trace.filter(x=>x===0x449f).length===5,"VCAL 5");
        for(let i=0;i<5;i++){
          const expected=sat(sat(Math.floor(body*(i?b[0x52de+i]:128)/128),65535)+delta,65535);
          check(m[0x382+2*i]===expected,[pulse,k,extra,trim,i,m[0x382+2*i],expected]);
        }
      }
      for(const base of [0,1,127,254,255])for(const corr of [-128,-1,0,1,127])
      for(const floor of [0,40,255])for(const ectFail of [0,32]){
        const m=altStart();
        m[0x210]=ectFail;m[0x2aa]=base;m[0x2ae]=corr&255;m[0x2b4]=253;m[0x2b6]=floor;m[0x2b7]=12;
        m[0x2ca]=254;m[0x2ad]=3;
        const res=okiSlice(b,m,0x26cd,0x27a0,0x200);
        const expected=Math.max(floor,sat(base+(ectFail?0:corr+1)-3,255));
        check(m[0x282]===expected&&m[0x283]===expected&&m[0x2b8]===sat(expected+12,255),[base,corr,floor,ectFail,expected,m[0x282],m[0x283],res.trace.at(-1)]);
      }
    });
    count++;
  }
  assert.equal(count,12);assert.deepEqual(errors,[]);console.log("PASS burn",count);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
