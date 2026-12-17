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
    await page.fill("#q","ICV");
    await page.locator(".item").filter({hasText:"IAB"}).click();
    const txt=await page.locator("#pane").innerText();
    const rom=fs.readFileSync(path.join(romDir,name));
    // stock P13 thresholds; P14/P39 have their own IAB pair, so there only the four conversions are checked
    if(await page.evaluate(()=>boardInfo(S.cur).model==="P13")) for(const rpm of [3972,3811,4630,4433]) assert(txt.includes(String(rpm)),txt);
    else assert.equal((txt.match(/≈ \d+ об\/мин/g)||[]).length,4,txt);
    await submit();
    assert(await page.evaluate(()=>!S.undo.length));
    for(const [id,bad,good] of [["1BA3",rom[0x1ba8],185],["1B96",rom[0x1b9b],198]]){
      await page.fill("#INTAKE-"+id,String(bad));await submit();
      assert(await page.evaluate(()=>!S.undo.length));
      await page.fill("#INTAKE-"+id,String(good));
    }
    await page.fill("#INTAKE-1BA8","192");
    await page.fill("#INTAKE-1B9B","204");
    await submit();
    await page.click("#undoBtn");
    assert(await page.evaluate(()=>S.cur.every((v,i)=>v===S.orig[i])));
    await page.click("#redoBtn");
    const expected=fs.readFileSync(path.join(romDir,name));
    expected[0x1ba3]=185;expected[0x1ba8]=192;
    expected[0x1b96]=198;expected[0x1b9b]=204;
    assert(await page.evaluate(buf=>S.cur.every((v,i)=>v===buf[i]),Array.from(expected)));
    const download=page.waitForEvent("download");
    await page.click("#saveBtn");
    expected[0x3a]=(expected[0x3a]-expected.reduce((s,x)=>s+x,0))&255;
    assert((await downloaded(page,await download)).equals(expected),name);
  }
  await page.evaluate(()=>{S.cur[0x1bac]=0;S.sel="INTAKE";refresh()});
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
