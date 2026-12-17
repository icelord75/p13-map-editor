// Run with node tests/egr.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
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
    await select("5372");
    const panel=page.locator(".egrSim");
    assert.equal(await panel.locator("td button").count(),110);
    const bad=await page.evaluate(()=>{
      const cams=boardInfo(S.cur).vtec?[true,false]:[false];
      const b=S.cur, input={cmd:true,lift:3,tcs:false,code:false,hi:false,at:false,rpm:3000,map:128};
      for(let x=0;x<256;x++){
        const on=egrDelay(b,0x5372,x),off=egrDelay(b,0x5376,x);
        if(on!==15+Math.floor(x/17)||off!==25-Math.floor(x/17))return "MAP "+x;
        let s={n:0,up:false,window:0,rise:0,fall:0};
        const step=lift=>s=egrStep(s,{...input,lift},on,off);
        if(step(2).up)return "hysteresis";
        for(let i=0;i<=on;i++)if(step(3).request!==(i===on))return "rise";
        if(!step(2).request)return "hold";
        for(let i=0;i<=off;i++)if(step(1).request!==(i<off))return "fall";
      }
      for(const hi of cams)for(const at of [true,false])for(const code of [true,false]){
        for(const row of [3,4,13,14]){
          const rpm=rpmAxis(b,hi)[row]+20;
          const pick=egrChoice(b,{...input,hi,at,code,rpm},{request:false});
          const alt=hi?(at?0x6664:0x66d2):(at?0x64c0:0x652e);
          if(pick.addr!==(code&&row>=4&&row<14?alt:hi?0x659c:0x63f8))return "address "+row;
        }
      }
      return null;
    });
    assert.equal(bad,null,name);
    await panel.locator('[name=cmd]').check();
    const step=n=>panel.locator('[data-n="'+n+'"]').click();
    const status=()=>panel.locator(".egrResult").textContent();
    await step(10);await step(10);await step(1);await step(1);
    assert.match(await status(),/63F8/);
    await step(1);
    assert.match(await status(),/652E/);
    await panel.locator('[name=tcs]').check();
    assert.match(await status(),/63F8/);
    await panel.locator('[name=code]').check();
    assert.match(await status(),/652E/);
    await panel.locator('[name=hi]').selectOption({index:1});
    await panel.locator('[name=at]').selectOption({index:1});
    if(await page.evaluate(()=>boardInfo(S.cur).vtec)){
      assert.match(await status(),/6664/);
      await panel.locator('[name=rpm]').fill("6500");
      assert.match(await status(),/659C/);
      await panel.locator('[data-k="37"]').click();
      assert.deepEqual(await page.evaluate(()=>[S.sel,S.cell.r,S.cell.c,S.undo.length]),["6664",3,7,0]);
    } else assert.match(await status(),/без VTEC/,name);
    for(const id of ["5372","5376"]){
      await select(id);
      const cell=page.locator("table.pts td.ed").nth(1);
      await cell.click();
      await cell.locator("input").fill("38");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(a=>S.cur[a+1],parseInt(id,16)),38);
      await page.evaluate(()=>undo());
      assert(await page.evaluate(()=>S.cur.every((x,i)=>x===S.orig[i])));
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
