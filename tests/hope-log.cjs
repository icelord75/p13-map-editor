// HOPE (HondaLogger v1.03) .xlg logs in the bench replay: parser, errors, UI.
// Run: node tests/hope-log.cjs ../ROM  (real logs from ../IMPORT/хопе are used if present)
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require("playwright-core");

// the default areas of HOPE set.ini: 00–0F, 10–1F, 20–2F, 3C, 9A–9B, A0, AD
const POS=[...Array(48).keys(),0x3C,0x9A,0x9B,0xA0,0xAD];
const rec=(h,m,s,tick,t)=>Buffer.from([h,m,s,tick,...POS.map(p=>t[p]??0)]);
const xlg=recs=>Buffer.concat([Buffer.from([POS.length]),...recs]);

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  p.setDefaultTimeout(4500);

  // 1. parser on synthetic records: 2000 rpm (period 937 = 0x03A9), 60 km/h, past midnight
  const run={0x00:0x03,0x01:0xA9,0x02:60,0x10:0x30,0x12:47,0x14:25,0x26:64,0x3C:7,0x9A:0xFF};
  const good=xlg([rec(23,59,59,150,run),rec(0,0,0,50,run),rec(0,0,0,77,{...run,0x02:61})]);
  const r=await p.evaluate(b=>{const f=hopeParseXlg(new Uint8Array(b));return f.map(x=>({t:x.t,len:x.p.length,p0:x.p[0],p1:x.p[1],p2:x.p[2],p38:x.p[38],p59:x.p[59]}))},[...good]);
  assert.equal(r.length,3);
  assert.deepEqual(r.map(x=>x.t),[0,0.5,0.635]);
  assert.deepEqual([r[0].len,r[0].p0,r[0].p1,r[0].p2,r[0].p38,r[0].p59],[60,3,0xA9,60,64,null]);
  assert.equal(r[2].p2,61);

  // 2. broken files are refused with a message
  for(const [bad,re] of [
    [Buffer.alloc(0),/Пустой файл/],
    [Buffer.from([0x10,...Array(20).fill(0)]),/свои области \(16 байт/],
    [good.subarray(0,good.length-1),/не делится/],
    [xlg([rec(25,0,0,0,run)]),/вне диапазона/],
  ]){
    const msg=await p.evaluate(b=>{try{hopeParseXlg(new Uint8Array(b));return "ok"}catch(e){return e.message}},[...bad]);
    assert.match(msg,re);
  }

  // 3. the bench opens a .xlg and replays it on the dials
  await p.setInputFiles("#fileIn",path.join(testRomDir,"P13.bin"));
  await p.waitForFunction(()=>S.name==="P13.bin");
  await p.click("#bench");
  assert.match(await p.locator("#obdFile").getAttribute("accept"),/\.xlg/);
  await p.setInputFiles("#obdFile",{name:"p39 f20.xlg",mimeType:"application/octet-stream",buffer:good});
  await p.waitForSelector("#obdExit:visible");
  assert.equal(await p.locator('[data-val=rpm]').textContent(),"2001");
  assert.equal(await p.locator('[data-val=speed]').textContent(),"60");
  assert.match(await p.locator("#obdMessage").textContent(),/p39 f20\.xlg/);
  await p.fill("#obdSeek","2");
  assert.equal(await p.locator('[data-val=speed]').textContent(),"61");
  await p.click("#obdExit");
  await p.setInputFiles("#obdFile",{name:"bad.xlg",mimeType:"application/octet-stream",buffer:Buffer.from([0x10,1,2,3])});
  await p.waitForFunction(()=>/свои области/.test(document.querySelector("#obdMessage").textContent));

  // 4. real logs, if the project folder has them
  const dir=path.resolve(__dirname,"../../IMPORT/хопе");
  const real=[];
  if(fs.existsSync(dir)) for(const d of [dir,path.join(dir,"hope_v1.03/Logs")])
    if(fs.existsSync(d)) for(const n of fs.readdirSync(d)) if(/\.xlg$/i.test(n)&&fs.statSync(path.join(d,n)).size>1) real.push(path.join(d,n));
  let total=0;
  for(const f of real){
    const res=await p.evaluate(b=>{const fr=hopeParseXlg(new Uint8Array(b));
      return {n:fr.length,mono:fr.every((x,i)=>!i||x.t>=fr[i-1].t),zero:fr.length<100||fr.every(x=>[3,4,5,6,7,10,14,22,28,29,30,31,33,35].every(i=>x.p[i]===0))}},[...fs.readFileSync(f)]);
    assert(res.mono,f+": time"); assert(res.zero,f+": unused table slots");
    total+=res.n;
  }
  assert.deepEqual(errors,[]);
  console.log(`hope-log: parser, 4 refusals, bench replay; real logs: ${real.length} files, ${total} records`);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
