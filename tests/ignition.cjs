// Run with node tests/ignition.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
// Angles in the preview are absolute: (x − z)·60/256 with z = idle cell 0x63F8 − 64 (ignZero), so the idle cell itself reads 15°.
const assert = require("node:assert/strict");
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
  const files=fs.readdirSync(romDir).filter(n=>/\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  for(const name of files){
    await page.setInputFiles("#fileIn",path.join(romDir,name));
    await page.waitForFunction(n=>S.name===n,name);
    const vtec=await page.evaluate(()=>boardInfo(S.cur).vtec);
    const z=await page.evaluate(()=>ignZero(S.cur));
    for(const id of ["63F8","64C0","652E","659C","6664","66D2"]){
      await select(id);
      const panel=page.locator(".spark");
      // board without VTEC: high-cam maps get the note and no angle preview
      if(!vtec && id>="659C"){ assert.equal(await panel.count(),0,id); assert.equal(await page.locator(".unusedNote").count(),1,id); continue; }
      assert.equal(await panel.count(),1,id);
      await page.locator('#gridTable td[data-r="3"][data-c="2"]').click();
      await page.keyboard.press("ArrowRight");
      const addr=parseInt(id,16)+33, high=addr>=0x659c;
      const row=["63F8","659C"].includes(id)?3:7;
      const b=fs.readFileSync(path.join(romDir,name));
      const deg=x=>((x-z)*60/256).toFixed(2)+"°";
      const values=()=>panel.locator("strong").allTextContents();
      assert.equal((await values())[0],deg(b[addr]));
      await panel.locator("details").evaluate(d=>d.open=true);
      for(const [mode,base] of (high?[0x510a,0x511e,0x6988]:[0x5132,0x5146,0x699c]).entries()){
        await panel.locator("select").selectOption({index:mode});
        await panel.locator('[data-term="load"]').fill("-255");
        assert.equal((await values())[2],deg(b[base+row]));
      }
      await panel.locator('[data-term="other"]').fill("600");
      assert.equal((await values())[3],deg(255));
      await panel.locator("button").click();
      assert.equal((await values())[1],deg(b[addr]));
      assert.equal(await page.evaluate(()=>S.undo.length),0);
    }
    if(name==="P13.bin"){
      await select("63F8");
      await page.evaluate(()=>applyEdits([{a:0x63f8,w:1,v:100}],"test"));
      // the edited byte is the idle cell, which also moves the zero: it reads 15° whatever its value
      assert.equal(await page.locator(".spark strong").first().textContent(),"15.00°");
      await page.evaluate(()=>undo());
      assert.equal(await page.evaluate(()=>S.cur.every((v,i)=>v===S.orig[i])),true);
    }
  }
  assert.deepEqual(errors,[]);
  console.log("PASS",editor,files.length,"ROMs");
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try {for (const editor of editors) await check(browser,editor);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
