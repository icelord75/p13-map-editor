// Run with node tests/o2.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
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
  await page.fill("#q","523f");
  await page.locator(".item").filter({hasText:"Closed Loop"}).click();
  const submit = () => page.locator("button[type=submit]").first().click();
  const unchanged = () => page.evaluate(() => S.undo.length===0 && S.cur.every((v,i)=>v===S.orig[i]));
  const files = fs.readdirSync(romDir).filter(f=>/\.bin$/i.test(f));
  assert(files.includes("Ab0VE_P13.bin"));
  for (const file of files) {
    await page.setInputFiles("#fileIn",path.join(romDir,file));
    await page.waitForFunction(name=>S.name===name,file);
    assert.equal(await page.locator("input[id^=o2-]").count(),47,file);
    await submit();
    assert(await unchanged(),file);
  }
  await page.setInputFiles("#fileIn",path.join(romDir,"Ab0VE_P13.bin"));
  await page.waitForFunction(()=>S.name==="Ab0VE_P13.bin");
  await page.fill("#o2-48CB","65535");
  await submit();
  assert(await unchanged());
  assert(await page.locator("form.o2 [role=alert]").isVisible());
  await page.getByText("Отменить ввод",{exact:true}).click();
  await page.fill("#o2-5241","186");
  await submit();
  assert(await unchanged());
  await page.getByText("Пороги USDM",{exact:true}).click();
  await submit();
  assert.deepEqual(await page.evaluate(()=>[...S.cur.slice(0x523F,0x5247)]),[186,46,169,87,186,59,169,148]);
  await page.click("#undoBtn");
  assert(await unchanged());
  await page.getByText("Пороги JDM",{exact:true}).click();
  await page.fill("#o2-47BA","513");
  await page.click("#saveBtn");
  assert(await unchanged());
  assert(await page.locator("form.o2[data-pending]").count());
  await submit();
  await page.click("#undoBtn");
  assert(await unchanged());
  await page.click("#redoBtn");
  const download=page.waitForEvent("download");
  await page.click("#saveBtn");
  const buf=(await downloaded(page,await download));
  const expected=fs.readFileSync(path.join(romDir,"Ab0VE_P13.bin"));
  expected.writeUInt16LE(513,0x47ba);
  expected.set([186,40,169,79,186,46,169,90],0x523f);
  expected[0x3a]=(expected[0x3a]-expected.reduce((s,x)=>s+x,0))&255;
  assert(buf.equals(expected),"Unexpected byte changes in exported ROM");
  await page.evaluate(()=>{S.cur[0x47b9]=0;refresh()});
  assert.equal(await page.locator("#o2-47BA").count(),0);
  assert.deepEqual(errors,[]);
  console.log("PASS",editor,files.length,"ROMs");
  await page.close();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  try {for (const editor of editors) await check(browser,editor);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
