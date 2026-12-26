// Run with node tests/knock.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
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
    for(const id of ["KNOCK","PHASE","RATIO"]){
      await select(id);
      assert.equal(await page.locator("form input").count(),id==="KNOCK"?10:id==="PHASE"?11:9);
      await submit();
    }
    await select("5000");
    const controls=page.locator("#pane .panel select");
    await controls.nth(0).selectOption({index:21});
    await controls.nth(1).selectOption({index:0});
    const floor=await page.evaluate(()=>S.cur[0x2676]);
    assert((await page.locator("#pane").textContent()).includes("0x2A9 = "+floor+" ("));
    await select("57C3");
    assert.equal(await page.locator("#pane tbody tr").count(),24);
    await page.evaluate(()=>{
      const owners=new Map();
      for(const t of CATALOG){
        if(t.feat && !["KNOCK","PHASE","RATIO"].includes(t.id))continue;
        for(const a of t.bytes||Array.from({length:t.n},(_,i)=>t.a+i)){
          if(owners.has(a) && (a>=0x57b0&&a<=0x57da||a>=0x5310&&a<0x5346))throw Error("Overlap "+a);
          owners.set(a,t.id);
        }
      }
      if(owners.get(0x57b0)!=="KNOCK"||owners.get(0x57af)!=="577F")throw Error("DTC boundary");
      for(let i=0;i<9;i++){
        const a=0x5310+6*i,t=CATALOG.find(t=>t.a===a);
        if(!t || t.n!==6 || layout(t).pts[1].y.a!==a+4 || S.cur[a]<=S.cur[a+3])throw Error("TPS "+a);
      }
      if(S.undo.length||S.cur.some((v,i)=>v!==S.orig[i]))throw Error("Unexpected edit");
    });
  }
  await page.setInputFiles("#fileIn",path.join(romDir,"P13.bin"));
  await page.waitForFunction(()=>S.name==="P13.bin");
  await page.fill("#q","2D77");
  await page.locator(".item").filter({hasText:"Откат угла"}).click();
  await page.fill("#KNOCK-57B0","68");await submit();
  assert(await page.evaluate(()=>!S.undo.length));
  await page.fill("#KNOCK-57B0","162");
  await page.fill("#KNOCK-2D77","14");await submit();
  assert(await page.evaluate(()=>!S.undo.length));
  await page.fill("#KNOCK-2D77","8");await submit();
  await page.click("#undoBtn");assert(await page.evaluate(()=>S.cur.every((v,i)=>v===S.orig[i])));
  await page.click("#redoBtn");
  await select("RATIO");
  await page.fill("#RATIO-545B","255");await submit();
  assert.equal(await page.evaluate(()=>S.cur[0x545b]),77);
  await page.fill("#RATIO-545B","76");await submit();
  await select("PHASE");
  await page.fill("#PHASE-51A3","12");await submit();
  assert.equal(await page.evaluate(()=>S.cur[0x51a3]),8);
  await page.fill("#PHASE-51A3","7");await submit();
  async function edit(id,index,value){
    await select(id);
    const cell=page.locator("#pane td.ed").nth(index);
    await cell.click();await cell.locator("input").fill(value);await cell.locator("input").press("Enter");
  }
  await edit("6A8B",16,"1.125");
  await edit("5340",0,"0");
  assert.equal(await page.evaluate(()=>S.cur[0x5340]),40);
  await edit("5340",1,"345");   // above 256 the low byte alone would nearly cut the fuel: refused
  assert.deepEqual(await page.evaluate(()=>[S.cur[0x5341],S.cur[0x5342]]),await page.evaluate(()=>[S.orig[0x5341],S.orig[0x5342]]));
  await edit("5340",1,"145");
  const download=page.waitForEvent("download");
  await page.click("#saveBtn");
  const actual=(await downloaded(page,await download));
  const expected=fs.readFileSync(path.join(romDir,"P13.bin"));
  expected[0x545b]=76;expected[0x57b0]=162;expected[0x2d77]=8;expected[0x51a3]=7;expected[0x6a9b]=144;
  expected.writeUInt16LE(145,0x5341);
  expected[0x3a]=(expected[0x3a]-expected.reduce((s,x)=>s+x,0))&255;
  assert(actual.equals(expected),"Unexpected changes in export");
  await page.evaluate(()=>{S.cur[0x13ca]=0;S.sel="KNOCK";refresh()});
  assert.equal(await page.locator("#KNOCK-13CD").count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS",editor,files.length,"ROMs");
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try {for (const editor of editors) await check(browser,editor);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
