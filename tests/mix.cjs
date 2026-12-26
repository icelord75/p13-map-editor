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
      const b=S.cur.slice(),check=(ok,msg)=>{if(!ok)throw Error(S.name+" "+msg)};
      check(benchKnown(b),"signature");
      for(const pc of [0x4545,0x4671,0x46b7,0x315a,0x1600,0x4f3e]){
        b[pc]^=1;check(!benchKnown(b),"bad "+hex(pc));b[pc]^=1;
      }
      const curve=(a,x)=>{while(x<b[a+2])a+=2;return dtcCurve(b,a,x)};
      for(let x=0;x<256;x++){
        const m=altStart(),run=(a,z,page=0x200,entry={},exit=-1)=>okiSlice(b,m,a,z,page,exit,null,entry).a;
        m[0xd8]=m[0xd9]=m[0xe0]=m[0x178]=x;
        m[0x288]=255-x;m[0x289]=120;m[0x216]=32;
        run(0x15af,0x15b7);run(0x1600,0x1608);
        run(0x1329,0x1339);run(0x13bb,0x13ca);
        check(m[0x152]===bootCurve(b,0x5215,x,7,1)&&m[0x17b]===curve(0x51cf,x)&&m[0x199]===curve(0x528b,x),"temperature "+x);
        run(0x1620,0x1635);
        const hot=curve(0x5803,x),cool=curve(0x580d,x);
        const interp=(a,v,lo,hi)=>lo+Math.trunc((hi-lo)*Math.min(1,Math.max(0,(v-b[a+2])/(b[a]-b[a+2]))));
        check(run(0x4f3e,0x4f4a)===(-interp(0x5800,255-x,cool,hot)&255),"air "+x);
        m[0x2b1]=run(0x12d2,0x12d8);m[0x2b0]=10;
        const mag=run(0x2422,0x2467);
        check(mag===Math.floor(Math.min(11,interp(0x507e,255-x,m[0x2b1],0))*m[0x2cb]/128),"warm "+[x,mag,m[0x2b0]]);
        m[0x11c]=0xa0;m[0x120]=x&1;
        const ve=x;
        m[0x1dc]=1;m[0x2b4]=0;   // above 13CD for less than 5 minutes: the floor 6922 is off; no knock retard
        m[0x183]=run(0x2d0b,0x2db5,0x100,{a:ve,usp:0x280});
        const rich=(ve>>1)>m[0x17b];
        check(!!(m[0x11c]&4)===rich,"gate "+x);
        run(0x30d1,0x30fb,0x100);
        const fuel=rich?Math.min(b[0x6921],Math.floor((ve>>1)*m[0x199]/128)):interp(x&1?0x51b9:0x51ba,x,m[0x17a],m[0x17b]);
        check((rich?m[0x183]:m[0x180])===fuel,"fuel "+[x,fuel,m[0x183],m[0x180]]);
        m[0x18f]=128;m[0x162]=32768;m[0x160]=32768+x;
        run(0x30fb,0x3186,0x100);
        const bar=512+Math.floor((512+curve(0x52ef,x))*curve(0x52e3,x)/512);
        const factor=Math.floor(Math.floor(Math.floor(fuel*64*bar/1024)*m[0x152]/65536)*m[0x160]/65536);
        check(m[0x154]===bar&&m[0x150]===factor,"mix "+[x,bar,m[0x154],factor,m[0x150]]);
      }
      const state=Object.assign(carStart(20),{mode:"run",rpm:1000,ticks:70});
      const u={gear:"N",gas:0,brake:0,steer:0,clutch:0,eld:true,iatC:-20,compare:b.slice()};
      for(let n=0;n<20;n++)carStep(b,state,u);
      const cold=state.ram[0x152];
      state.temp=88;u.iatC=80;
      for(let n=0;n<20;n++)carStep(b,state,u);
      check(state.ram[0x152]!==cold&&state.peer.ram[0x152]===state.ram[0x152],"IAT common");
      check(!(state.ram[0x127]&1),"VTEC hot latch");
      const frame=benchParseCsv([liveHeader,benchCsvRow(state,u,0,0)].join("\n"))[0];
      check(frame.p[17]===ectRaw(80),"CSV IAT");
      const lerp=(x,y,w)=>x+Math.trunc((y-x)*w/65536);
      // carMap gives the absolute angle (x − z)·60/256, z = ignZero(b); compare the raw map value
      for(const high of [false,true]){
        const axis=i=>rd(b,(high?0x6028:0x6000)+2*i,2);
        for(let x=0;x<256;x++){
          const i=x%19,period=x<19?axis(i):Math.round((axis(i)+axis(i+1))/2);
          const p=carMap(b,1875000/period,0,high,x);
          let r=0,c=0;
          while(r<18&&axis(r+1)>period)r++;
          while(c<8&&b[0x6051+c]<=x)c++;
          const wx=Math.floor(65536*(x-b[0x6050+c])/(b[0x6051+c]-b[0x6050+c]+(c===8)));
          const wy=Math.floor(65536*(Math.min(period,axis(0)-1)-axis(r+1))/(axis(r)-axis(r+1)));
          check(p.r===r&&p.c===c&&p.xCol===wx/65536&&p.xRow===1-wy/65536,"axis "+[x,r,c,p.r,p.c,wx,wy,p.xCol,p.xRow]);
          for(const [base,val] of [[high?0x6172:0x60aa,p.ve],[high?0x659c:0x63f8,Math.round(p.ign*256/60)+ignZero(b)]]){
            const a=base+r*10+c;
            const expected=lerp(lerp(b[a+10],b[a+11],wx),lerp(b[a],b[a+1],wx),wy);
            check(val===expected,"map "+[x,high,base,val,expected]);
          }
        }
      }
    });
    count++;
  }
  await p.click("#bench");
  await p.evaluate(()=>{const el=document.querySelector("#benchIat");for(let d=el.closest("details");d;d=d.parentElement.closest("details"))d.open=true});
  await p.selectOption("#benchIat","80");
  await p.click("#keyOn");await p.click("#crank");
  await p.click("#ecuWhy > summary");
  await p.waitForFunction(()=>document.querySelector("#ecuWhy").textContent.includes("IAT "+ectRaw(80)+" (коды)"));
  await p.click("#restart");assert.equal(await p.inputValue("#benchIat"),"25");
  assert.equal(count,12);assert.deepEqual(errors,[]);console.log("PASS mix",count);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
