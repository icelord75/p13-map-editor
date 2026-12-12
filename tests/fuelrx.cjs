// Run with node tests/fuelrx.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const [romDir, ...editors] = process.argv.slice(2);
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));

async function check(browser, editor) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, r => r.abort());
  await page.goto(pathToFileURL(editor).href);
  const select=id=>page.evaluate(id=>{S.sel=id;refresh()},id);
  const submit=()=>page.locator("form button[type=submit]").first().click();
  const files=fs.readdirSync(romDir).filter(n=>/\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  for(const name of files){
    await page.setInputFiles("#fileIn",path.join(romDir,name));
    await page.waitForFunction(n=>S.name===n,name);
    for(const id of ["AFTER","TRANSIENT","52DF"]){
      await select(id);
      assert(await page.locator("form input").count()>=4,id);
      await submit();
      assert(await page.evaluate(()=>!S.undo.length));
    }
    for(const id of ["522A","537A","6A2A","56E4","TCSFUEL","5310","KNOCK","5000"]){
      await select(id);
      assert(await page.locator("#pane .model").count(),id);
    }
    assert(await page.evaluate(()=>afterStart(52).total===174));
  }
  await page.setInputFiles("#fileIn",path.join(romDir,"P13.bin"));
  await page.waitForFunction(()=>S.name==="P13.bin");
  assert.deepEqual(await page.evaluate(()=>[199,200,245].map(x=>afterStart(x).total)),[1707,960,1936]);
  await select("KNOCK");
  assert.equal(await page.evaluate(()=>{
    let valid=0;
    for(let word=0;word<65536;word+=16){
      let a=word, even=0, odd=0;
      for(let i=0;i<5;i++){
        odd+=a>>>15;even+=(a>>>14)&1;a=a*4&65535;
      }
      const expected=(a>>>14)===3 && ((even|odd)&1)===0;
      if((knockFrameErrors(word).length===0)!==expected)throw Error("RX "+word.toString(16));
      valid+=Number(expected);
    }
    return valid;
  }),256);
  for(const [word,pattern] of [["0030",/прошёл/],["A5 30",/прошёл/],["0031",/тетрада/],["0000",/первая пара/],["0070",/P0IO.1/],["00B0",/P0IO.2/],["xy",/четыре/],["A5F0",/P0IO.1.*P0IO.2/]]){
    await page.fill("#rxWord",word);
    assert.match(await page.innerText("#rxCheck"),pattern);
  }
  for(const [sample,match] of [["00 80 00 00 00 00",/Нулевой/],["02 0C 10 00 00 00",/Нулевой/],["02 0D 00 40 00 00",/из RX/],["02 80 00 00 02 00",/Удержание/],["02 80 10 00 02 02",/6A02/],["02 80 00 80 02 00",/6A16/]]){
    await page.fill("#rxFlags",sample);assert.match(await page.innerText("#rxSource"),match);
  }
  assert.match(await page.innerText("#rxResult"),/82 .*19\.219/);
  await select("AFTER");
  await page.fill("#AFTER-2B3A","0");await submit();
  assert(await page.evaluate(()=>!S.undo.length));
  await page.fill("#AFTER-2B3A","1000");await submit();
  await select("TRANSIENT");
  await page.fill("#TRANSIENT-29CA","160");await submit();
  await select("52DF");
  await page.fill("input[id='52DF-52DF']","144");await submit();
  await page.click("#undoBtn");assert.equal(await page.evaluate(()=>S.cur[0x52df]),128);
  await page.click("#redoBtn");
  const expected=fs.readFileSync(path.join(romDir,"P13.bin"));
  expected.writeUInt16LE(1000,0x2b3a);expected[0x29ca]=160;expected[0x52df]=144;
  expected[0x3a]=(expected[0x3a]-expected.reduce((s,x)=>s+x,0))&255;
  const download=page.waitForEvent("download");await page.click("#saveBtn");
  assert(fs.readFileSync(await (await download).path()).equals(expected));
  await page.evaluate(()=>{S.cur[0x2b39]=0;S.sel="AFTER";refresh()});
  assert.equal(await page.locator("form input").count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS",editor,files.length,"ROMs");
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try {for (const editor of editors) await check(browser,editor);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
