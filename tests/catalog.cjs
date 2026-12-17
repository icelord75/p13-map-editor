// Run with node tests/catalog.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
// Two-threshold tables read by interp2_r67 (format x2: ignition 507E/5800, warm-up enrichment 51B9-51BE)
// and the merged DTC threshold table 574E; idle PID gain sets 5547-5550 (3 bytes each) and other 1.2.4 formats;
// every catalogue entry opens without a page error on every ROM.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const [romDir = path.resolve(__dirname, "../../ROM"), ...editors] = process.argv.slice(2);
const X2 = [0x507E, 0x5800, 0x51B9, 0x51BA, 0x51BD, 0x51BE];
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));

async function check(browser, editor) {
  const page = await browser.newPage({locale:"ru-RU"});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, r => r.abort());
  await page.goto(pathToFileURL(editor).href);
  const select = id => page.evaluate(id => { S.sel = id; refresh(); }, id);

  // catalogue: 576F/5775 are part of 574E (49 bytes, indices 0-48)
  const cat = await page.evaluate(() => CATALOG.map(t => ({id:t.id, a: t.a, n: t.n, f: t.f, bytes: t.bytes || null})));
  const at = a => cat.find(t => t.a === a);
  assert.equal(at(0x6D56).n, 25);
  assert.equal(at(0x574E).n, 49);
  assert(!at(0x576F) && !at(0x5775));
  assert(!at(0x51BB) && !at(0x51BC));
  for (const a of X2) {
    assert.equal(at(a).f, "x2");
    assert.deepEqual(at(a).bytes, [a, a + 2]);
  }
  for (const [a, f, n] of [[0x5547, "raw", 3], [0x554A, "raw", 3], [0x554D, "raw", 3], [0x5550, "raw", 3],
                            [0x5554, "w", 4], [0x5247, "raw", 2]]) {
    assert.equal(at(a).f, f, a.toString(16));
    assert.equal(at(a).n, n, a.toString(16));
  }
  // "?" entries are hidden; since 1.2.4 only 69D2/69DC (no code references) stay hidden;
  // 52DF is edited in the channel-multiplier panel (same id), so it has no catalogue entry
  assert(!at(0x69D2) && !at(0x69DC));
  assert.equal(await page.evaluate(() => CATALOG.filter(t => t.id === "52DF").length), 1);
  assert.equal(await page.evaluate(() => CATALOG.filter(t => !t.feat).length), 205);

  const files = fs.readdirSync(romDir).filter(n => /\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  for (const name of files) {
    await page.setInputFiles("#fileIn", path.join(romDir, name));
    await page.waitForFunction(n => S.name === n, name);
    for (const a of X2) {
      const id = a.toString(16).toUpperCase();
      await select(id);
      const rows = page.locator("table.pts tbody tr");
      assert.equal(await rows.count(), 2);
      assert.equal(await rows.nth(0).locator("td").nth(2).textContent(), "0x" + id);
      assert.equal(await rows.nth(1).locator("td").nth(2).textContent(), "0x" + (a + 2).toString(16).toUpperCase());
      const [hi, lo] = await page.evaluate(a => [S.cur[a], S.cur[a + 2]], a);
      assert(hi > lo, name + " " + id + ": upper threshold above lower");

      // edit the lower threshold: only byte a+2 changes
      const cell = rows.nth(1).locator("td.ed");
      await cell.click();
      await cell.locator("input").fill(String(lo - 1));
      await page.keyboard.press("Enter");
      const d = await page.evaluate(() => S.cur.reduce((r, x, i) => x !== S.orig[i] ? r.concat(i) : r, []));
      assert.deepEqual(d, [a + 2]);
      assert.equal(await page.evaluate(a => diffCount(S.cur, S.orig, CATALOG.find(t => t.a === a)), a), 1);
      await page.evaluate(() => undo());

      // lower equal to upper is refused: the ECU would divide by 0
      await cell.click();
      await cell.locator("input").fill(String(hi));
      await page.keyboard.press("Enter");
      assert(await page.evaluate(() => S.cur.every((x, i) => x === S.orig[i])));
    }
    // Feature IDs such as KNOCK are not ROM addresses.
    for (const {id} of cat) {
      const opened=await page.evaluate(id=>{
        S.sel=id;
        renderPane();
        return document.querySelector("#pane").childElementCount>0;
      },id);
      assert(opened,name+" "+id);
      assert.deepEqual(errors, [], name+" "+id);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS", editor, files.length, "ROMs");
  await page.close();
}
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  try { for (const editor of editors) await check(browser, editor); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
