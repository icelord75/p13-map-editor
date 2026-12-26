// Run with node tests/tools.cjs /path/to/ROM
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const assert=require("node:assert/strict");
const {downloaded}=require("./download.cjs");
const fs=require("node:fs"),path=require("node:path");
const {chromium}=require("playwright-core");
const rom=testRomDir;
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try {
    const page=await browser.newPage({locale:"ru-RU",viewport:{width:1920,height:1080}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on("pageerror",e=>{errors.push(e.message);console.error(e.message);});
    await page.route(/^https?:/,r=>r.abort());
    await page.goto(require("node:url").pathToFileURL(path.join(__dirname,"../index.html")).href);
    const dialog=page.locator("#romTools");
    const click=name=>dialog.getByRole("button",{name,exact:true}).click();
    const files=fs.readdirSync(rom).filter(n=>/\.bin$/i.test(n));
    for(const name of files){
      await page.setInputFiles("#fileIn",path.join(rom,name));
      await page.waitForFunction(n=>S.name===n,name);
      const warnings=await page.evaluate(()=>inspectRom(S.cur));
      assert.deepEqual(warnings,[],name+" "+warnings);
      await page.click("#passport");
      assert(await dialog.locator("tbody tr").count());
      await click("Холостой ход");
      await dialog.locator("[name=now]").fill("800");
      await dialog.locator("[name=old]").fill("800");
      assert.match(await dialog.locator(".calcOut").innerText(),/2048/);
      await click("Впрыск");
      assert.equal(await dialog.locator("tbody tr").count(),4);
      await click("Проверка");
      assert.equal(await dialog.locator(".warn").count(),0);
      await click("Закрыть");
      assert(await page.evaluate(()=>!S.undo.length&&S.cur.every((v,i)=>v===S.orig[i])));
    }
    await page.setInputFiles("#fileIn",path.join(rom,"P13.bin"));
    await page.waitForFunction(()=>S.name==="P13.bin");
    const checks=await page.evaluate(()=>{
      const b=S.cur.slice();b.set([36,10,46],0x5547);
      const x={gain:0x5547,acc:1000,min:0,max:16384,now:750,target:1000,old:1000};
      const i=idleTerms(b,x), j=idleTerms(b,{...x,max:1001});
      b[0x52df]=192;
      const f=injectorTicks(b,{pulse:600,factor:512,node:1,extra:0,channels:true,ch0:8,ch1:0,ch2:0,ch3:0})[0];
      return [i.p,i.step,i.d,i.out,j.next,f.ticks-rd(b,0x52ff,2)];
    });
    assert.deepEqual(checks,[87,625*10/256,112,1223,1000,908]);
    await page.setInputFiles("#refIn",path.join(rom,"P13SKU85005.BIN"));
    await page.locator(".view3d").getByText("Разница",{exact:true}).click();
    assert.match(await page.locator(".view3d").innerText(),/Δ по индексам/);
    assert.equal(await page.evaluate(()=>applyEdits([{a:0x6051,w:1,v:0}],"test")),false,"an axis the ECU cannot search is refused");
    await page.evaluate(()=>{S.cur[0x6051]=0;refresh()});   // as in a file that came with such an axis
    await page.click("#saveBtn");
    assert.match(await dialog.innerText(),/6051/);
    await click("Вернуться");
    await page.click("#saveBtn");
    const download=page.waitForEvent("download");
    await click("Скачать с предупреждениями");
    const out=await downloaded(page,await download);
    assert.equal(out[0x6051],0);
    assert.equal(out.reduce((a,b)=>a+b,0)%256,0);
    assert.deepEqual(errors,[]);
    console.log("PASS tools",files.length,"ROMs");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
