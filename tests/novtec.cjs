// Run with node tests/novtec.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
// Board model and hardware from the board variants (0x6CFF / 0x6D56): P13 with VTEC, P14 and P39 on the same code without it.
// Without VTEC the high-cam tables are marked in the list, carry a note and get no 3D view; P13 ROMs are left as they were.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const [romDir = path.resolve(__dirname, "../../ROM"), ...editors] = process.argv.slice(2);
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));

// expected board for the non-P13 samples; every other file in the folder must be a P13 with VTEC and knock control
const ANY = {model: null, vtec: true, knock: true, pill: "плата: несколько моделей"};
const BOARDS = {
  "Ab0VE_P13.bin": ANY, "H22A_P13_FAST-TRACK_TUNE_RACING.bin": ANY,   // universal coding: 16 variants of all five board models
  "P14-jdm.bin": {model: "P14", vtec: false, knock: true, pill: "P14 · без VTEC"},
  "P14-g50.bin": {model: "P14", vtec: false, knock: false, pill: "P14 · без VTEC · без контроля детонации"},
  "P39-N50.bin": {model: "P39", vtec: false, knock: false, pill: "P39 · без VTEC · без контроля детонации"},
  "P39-N51.bin": {model: "P39", vtec: false, knock: false, pill: "P39 · без VTEC · без контроля детонации"},  // N50 + revision 51 fixes
  // HondaOLD archive (drive2, 30.12.2026): byte 0 of the variant confirms model 1 = P12 and 0 = P51 (P50 picks 0 too)
  "P13-G00.bin": {model: "P13", vtec: true, knock: false, pill: "P13 · без контроля детонации"},  // variant 20
  "P14-q00.bin": {model: "P14", vtec: false, knock: true, pill: "P14 · без VTEC"},
  "P12-A00.bin": {model: "P12", vtec: false, knock: false, pill: "P12 · без VTEC · без контроля детонации"},
  "P12P39.bin": {model: "P12", vtec: false, knock: false, pill: "P12 · без VTEC · без контроля детонации"},
  "P51-innova.bin": {model: "P11/P51", vtec: false, knock: true, pill: "P11/P51 · без VTEC"},
  "P50-obd1.bin": {model: "P11/P51", vtec: false, knock: false, pill: "P11/P51 · без VTEC · без контроля детонации"},
};

async function check(browser, editor) {
  const page = await browser.newPage({locale:"ru-RU",viewport: {width: 1920, height: 1080}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, r => r.abort());
  await page.goto(pathToFileURL(editor).href);
  await page.evaluate(() => localStorage.removeItem("p13-view3d"));
  const select = id => page.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id);
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const files = fs.readdirSync(romDir).filter(n => /\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  for (const name of Object.keys(BOARDS)) assert(files.includes(name), "missing sample " + name);
  const nHi = await page.evaluate(() => CATALOG.filter(t => HICAM.has(t.id)).length);
  assert.equal(nHi, await page.evaluate(() => HICAM.size), "every HICAM id is in the catalogue");

  for (const name of files) {
    await page.setInputFiles("#fileIn", path.join(romDir, name));
    await page.waitForFunction(n => S.name === n, name);
    const want = BOARDS[name] || {model: "P13", vtec: true, knock: true, pill: "P13"};
    const bi = await page.evaluate(() => boardInfo(S.cur));
    assert.deepEqual({model: bi.model, vtec: bi.vtec, knock: bi.knock}, {model: want.model, vtec: want.vtec, knock: want.knock}, name);
    const pills = await page.locator("#pills .pill").allInnerTexts();
    assert(pills.includes(want.pill), name + ": " + pills.join(" | "));

    await page.fill("#q", "");
    const unused = page.locator("#list .item.unused");
    await page.evaluate(() => { S.collapsed.clear(); refresh(); });
    if (want.vtec) assert.equal(await unused.count(), 0, name);
    else {
      assert.equal(await unused.count(), nHi, name);
      assert.equal(await page.locator("#list .item.unused .tag").first().innerText(), "нет VTEC");
      // high-cam map: note, table, no 3D; low-cam map: 3D as usual
      await select("659C"); await settle();
      assert.equal(await page.locator(".unusedNote").count(), 1, name);
      assert.equal(await page.locator(".view3d").count(), 0, name);
      assert.equal(await page.locator("#pane table").count() > 0, true, name);
      await select("63F8"); await settle();
      assert.equal(await page.locator(".unusedNote").count(), 0, name);
      assert(await page.locator(".view3d").isVisible(), name);
      // a non-grid high-cam table gets the note too
      await select("56B6");
      assert.equal(await page.locator(".unusedNote").count(), 1, name);
    }
    await select("KNOCK");
    assert.equal(await page.locator(".knockNote").count(),want.knock?0:1,name);
    if (want.vtec) { await select("659C"); await settle(); assert.equal(await page.locator(".unusedNote").count(), 0, name); }
  }

  // 0x7FF1 = 0 -> the variant is fixed by 0x7FF2; an unknown coding hides nothing
  await page.setInputFiles("#fileIn", path.join(romDir, "P14-jdm.bin"));
  await page.waitForFunction(() => S.name === "P14-jdm.bin");
  const r = await page.evaluate(() => {
    const out = [];
    for (const v of [5, 7]) { const b = S.cur.slice(); b[0x7FF1] = 0; b[0x7FF2] = v; out.push([boardInfo(b), b[0x6CFF + 4 * v + 3] & 1, b[0x6CFF + 4 * v]]); }
    const b=S.cur.slice();
    b[0x7FF1]=0;b[0x7FF2]=0xC5;
    b[0x6CFF+4*5+1]=1;b[0x6CFF+4*5+2]=16;
    const fixed=[boardInfo(b).variants,spdCfg(b),eldCfg(b),cfgVariants(b,16)];
    b[0x7FF1]=255;b.fill(255,0x6D56,0x6D56+25);
    b[0x6D56]=0x45;b[0x6D57]=5;b[0x6D56+25]=7;
    const indexed=boardInfo(b).variants;
    const none = S.cur.slice(); none.fill(0xFF, 0x6D56, 0x6D56 + 26);
    return {masked:fixed,indexed,fixed: out, none: boardInfo(none)};
  });
  assert.deepEqual(r.masked,[[5],{on:1,off:0},{on:0,off:1},{on:1,off:0}]);
  assert.deepEqual(r.indexed,[5]);
  for (const [bi, vbit, b0] of r.fixed) {
    assert.equal(bi.variants.length, 1);
    assert.equal(bi.vtec, !!vbit);
    assert.equal(bi.model, {2: "P13", 3: "P14", 4: "P39"}[b0] || null);
  }
  assert.deepEqual([r.none.vtec, r.none.knock, r.none.model], [true, true, null]);
  assert.deepEqual(errors, []);
  console.log("PASS", editor, files.length, "ROMs,", nHi, "high-cam tables");
  await page.close();
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try { for (const e of editors) await check(browser, e); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
