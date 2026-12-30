// Run with node tests/fuelrx.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
const assert = require("node:assert/strict");
const {downloaded}=require("./download.cjs");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const [romDir = path.resolve(__dirname, "../../ROM"), ...editors] = process.argv.slice(2);
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));

async function check(browser, editor) {
  const page = await browser.newPage({locale:"ru-RU"});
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
    await select("KNOCK");
    // revision-51 code (0x7000–0x715F patches): USDM P13, P13-J51-E6, P39-N51 and from the HondaOLD archive P13-Q00, P13-G00, P51, P50
    const alternate=["P13ORG50751.bin","P13SKU85005.BIN","P13_xs.bin","P13-J51-E6.bin","P39-N51.bin","P13-Q00.bin","P13-G00.bin","P51-innova.bin","P50-obd1.bin"].includes(name);
    await page.evaluate(alt=>{
      const branch=txBranch(S.cur);
      if(branch!==(alt?"70E0":"20D5"))throw Error("Unexpected variant "+branch);
      for(let i=0;i<1024;i++){
        const g=i&255;
        const flag=txBit9(S.cur,i>>9,(i>>7)&2,g);
        if(flag!==(i>=256 || (alt?g>0&&g<244:g>244)))throw Error("TX.9 "+i);
        let a=1,b=1;
        for(let k=0;k<10;k+=2){a^=i>>k&1;b^=i>>(k+1)&1;}
        const word=i|(a<<10)|(b<<11);
        if(txParity(i)!==word)throw Error("TX parity "+i);
      }
      const copy=S.cur.slice();copy[0x20d5]=0;
      if(txBit9(copy,0,0,1)!==null)throw Error("Unknown variant");
    },alternate);
    assert.deepEqual(await page.evaluate(()=>[0,1,9,10,11,15].map(n=>txLoadRange(S.cur,n))),
      ["0","1…47","240…254","255","вне штатной шкалы","резервный код при 0x232.4"]);
    await page.fill("#txWord","0C A5");
    assert.match(await page.innerText("#txCheck"),/прошёл/);
    assert.match(await page.innerText("#txDetails"),/144…175/);
    await page.fill("#txFlags","00 00 A0");
    assert.match(await page.innerText("#txSource"),alternate?/бит 9 = 1/:/бит 9 = 0/);
    await page.fill("#txFlags","00 00 F4");
    assert.match(await page.innerText("#txSource"),/бит 9 = 0/);
    for(const [word,re] of [["A5",/три/],["FFFF",/12 бит/],["8A5",/C000.0/],["4A5",/C000.1/],["CA5",/прошёл/]]){
      await page.fill("#txWord",word);assert.match(await page.innerText("#txCheck"),re);
    }
    assert(await page.evaluate(()=>!S.undo.length && S.cur.every((v,i)=>v===S.orig[i])));
    if(await page.evaluate(()=>boardInfo(S.cur).model==="P13")) assert(await page.evaluate(()=>afterStart(52).total===174));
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
  assert((await downloaded(page,await download)).equals(expected));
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
