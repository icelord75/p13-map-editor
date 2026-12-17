// English interface: no Cyrillic on any map, tab or tool, and switching the language keeps the open ROM.
// Run with node tests/i18n.cjs /path/to/ROM   (SHOW=all prints every leftover string)
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),url=require("node:url");
const {chromium}=require("playwright-core");
const romDir=testRomDir;
const editor=url.pathToFileURL(path.join(__dirname,"../index.html")).href;

// Text nodes outside <script>/<style> (hidden ones too, they may appear later) and user-facing attributes.
function leftovers(){
  const CY=/[А-Яа-яЁё]/, out=new Set();
  const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let n;(n=w.nextNode());){
    const p=n.parentElement; if(!p||p.closest("script,style,#langSel")) continue;
    const v=n.nodeValue; if(CY.test(v)) out.add(v.trim().slice(0,90));
  }
  for(const el of document.querySelectorAll("[title],[placeholder],[aria-label]"))
    for(const a of ["title","placeholder","aria-label"]){ const v=el.getAttribute(a); if(v&&CY.test(v)) out.add(a+": "+v.slice(0,80)); }
  for(const el of document.querySelectorAll("input,textarea")) if(CY.test(el.value||"")) out.add("value: "+el.value.slice(0,80));
  return [...out];
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
  const found=new Map(); const note=(where,list)=>{ for(const x of list){ if(!found.has(x)) found.set(x,where); } };
  try{
    const page=await browser.newPage({locale:"en-US",viewport:{width:1600,height:1000}});
    page.setDefaultTimeout(8000);
    const errors=[]; page.on("pageerror",e=>errors.push(e.message));
    page.on("dialog",d=>d.dismiss());
    await page.route(/^https?:/,r=>r.abort());
    await page.addInitScript({content:"window.leftovers="+leftovers.toString()});
    await page.goto(editor);
    assert.equal(await page.evaluate(()=>LANG),"en");
    assert.equal(await page.evaluate(()=>document.documentElement.lang),"en");
    note("start",await page.evaluate(()=>leftovers()));

    for(const name of ["P13.bin","P14-jdm.bin"]){
      if(!fs.existsSync(path.join(romDir,name))) continue;
      await page.setInputFiles("#fileIn",path.join(romDir,name));
      await page.waitForFunction(n=>S.name===n,name);
      // every catalogue entry, with all <details> opened
      const ids=await page.evaluate(()=>CATALOG.map(t=>t.id));
      console.log(name,"maps",ids.length);
      for(const id of ids){
        const list=await page.evaluate(id=>{ S.sel=id; renderPane(); document.querySelectorAll("#pane details").forEach(d=>d.open=true); return leftovers(); },id);
        note(name+" map "+id,list);
      }
      // the tools dialog: every tab, then the fault simulator and the emulator controls
      await page.click("#passport");
      const tabs=await page.$$eval("#romTools nav button",b=>b.map(x=>x.textContent));
      console.log(name,"tabs",tabs.join(", "));
      for(let i=0;i<tabs.length;i++){
        await page.locator("#romTools nav button").nth(i).click();
        await page.evaluate(()=>document.querySelectorAll("#romTools details").forEach(d=>d.open=true));
        note(name+" tab "+tabs[i],await page.evaluate(()=>leftovers()));
        // press the safe buttons of the tab once (no file pickers, no downloads, no close)
        const buttons=await page.$$eval("#romTools section button:not([disabled])",b=>b.length);
        for(let k=0;k<Math.min(buttons,40);k++){
          const btn=page.locator("#romTools section button:not([disabled])").nth(k);
          const label=(await btn.textContent().catch(()=>""))||"";
          if(/download|save|close|csv|record|open/i.test(label)) continue;
          await btn.click({timeout:1000}).catch(()=>{});
        }
        await page.evaluate(()=>document.querySelectorAll("#romTools details").forEach(d=>d.open=true));
        note(name+" tab "+tabs[i]+" after clicks",await page.evaluate(()=>leftovers()));
        if(!(await page.locator("#romTools").evaluate(d=>d.open))) await page.click("#passport");
      }
      await page.evaluate(()=>document.querySelector("#romTools").close());
    }
    assert.deepEqual(errors,[],"page errors");

    // switching language keeps ROM, edits and undo history
    await page.setInputFiles("#fileIn",path.join(romDir,"P13.bin"));
    await page.waitForFunction(()=>S.name==="P13.bin");
    await page.evaluate(()=>{ const a=0x63F8; S.cur[a]^=1; S.undo.push({label:"test",rec:[[a,S.orig[a],S.cur[a]]]}); refresh(); });
    await Promise.all([page.waitForNavigation(),page.selectOption("#langSel","ru")]);
    await page.waitForFunction(()=>typeof S==="object"&&S.name==="P13.bin");
    assert.equal(await page.evaluate(()=>LANG),"ru");
    assert.equal(await page.evaluate(()=>S.undo.length),1);
    assert.equal(await page.evaluate(()=>S.cur[0x63F8]^S.orig[0x63F8]),1);
    assert.match(await page.locator("label[for=fileIn]").innerText(),/Открыть/);
    await Promise.all([page.waitForNavigation(),page.selectOption("#langSel","en")]);
    await page.waitForFunction(()=>typeof S==="object"&&S.name==="P13.bin");
    assert.match(await page.locator("label[for=fileIn]").innerText(),/Open/);
    assert.equal(await page.evaluate(()=>S.cur[0x63F8]^S.orig[0x63F8]),1);
    await page.evaluate(()=>localStorage.removeItem("p13-lang"));
    assert.deepEqual(errors,[],"page errors");

    // first start: Russian for ru, uk, be, kk browsers, English otherwise
    for(const [locale,want] of [["ru-RU","ru"],["uk-UA","ru"],["be-BY","ru"],["kk-KZ","ru"],["de-DE","en"]]){
      const ctx=await browser.newContext({locale}); const p=await ctx.newPage();
      await p.goto(editor);
      assert.equal(await p.evaluate(()=>LANG),want,locale);
      await ctx.close();
    }

    const all=[...found.entries()];
    for(const [x,where] of all.slice(0,process.env.SHOW?1e9:30)) console.log(`  [${where}] ${x}`);
    assert.equal(all.length,0,`${all.length} Cyrillic strings left in the English interface`);
    console.log("PASS i18n");
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e.message||e); process.exitCode=1; });
