// Run with node tests/p0l.cjs /path/to/ROM [editor.html ...]. ROMs stay local; P0L images are in ROM/related-code.
// P0L (Accord F20, 37820-P0L-G50 and G10): same main map block 0x6000–0x67FF as P13 (matched by the code that reads it),
// no VTEC (high-cam tables are FF). The editor recognises both builds, shows only the main maps, hides what
// depends on P13 code and RAM, takes the ignition zero from the warm idle point, and saves with a fixed checksum.
// Opening a P13 afterwards brings the full catalogue back.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const {downloaded} = require("./download.cjs");
const [romDir = path.resolve(__dirname, "../../ROM"), ...editors] = process.argv.slice(2);
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));
const rel = path.join(romDir, "related-code");
const IDS = ["6000", "6050", "605A", "606E", "60AA", "623A", "62A8", "63F2", "63F8", "64C0", "652E", "6740", "67AE"];

async function check(browser, editor) {
  const page = await browser.newPage({locale: "ru-RU", viewport: {width: 1600, height: 1000}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, r => r.abort());
  await page.goto(pathToFileURL(editor).href);
  const select = id => page.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id);
  const nP13 = await page.evaluate(() => CATALOG.length);

  for (const name of ["P0L-G00.bin", "P0L-G10.bin"]) {
    const file = path.join(rel, name), img = fs.readFileSync(file);
    await page.setInputFiles("#fileIn", file);
    await page.waitForFunction(n => S.name === n, name);
    assert.equal(await page.locator("#pane .msg.err").count(), 0, name + ": opens");
    assert.equal(await page.evaluate(() => S.kind), "P0L", name);
    assert.deepEqual(await page.evaluate(() => CATALOG.map(t => t.id).sort()), IDS, name + ": main maps only");
    assert.equal(await page.evaluate(() => CATALOG.filter(t => t.feat || t.hi || HICAM.has(t.id)).length), 0);
    const pills = await page.locator("#pills .pill").allInnerTexts();
    assert(pills.includes("P0L · без VTEC"), name + ": " + pills.join(" | "));
    assert(pills.includes("сумма OK"), name);
    for (const id of ["faults", "bench", "passport", "liveBtn"]) assert(await page.locator("#" + id).isDisabled(), name + " " + id);
    assert(!await page.locator("#ecuBtn").isDisabled(), name + ": ECU port stays");

    // axes straight from the ROM bytes: 20 periods at 0x6000 (500…8012 rpm), 10 load columns at 0x6050
    const want = Array.from({length: 20}, (_, i) => Math.round(1875000 / img.readUInt16LE(0x6000 + 2 * i)));
    const axis = (await page.evaluate(() => rpmAxis(S.cur, false))).map(Math.round);
    assert.deepEqual(axis, want, name + ": rpm axis");
    assert.equal(axis[0], 500); assert.equal(axis[19], 8013);
    // warm idle 750 rpm, MAP 28 kPa -> ignition map ≈ 93 -> zero 29 (P13 rule would give 0x63F8 − 64 = 27)
    assert.equal(await page.evaluate(() => ignZero(S.cur)), 29, name + ": ignition zero");

    for (const id of IDS) {
      await select(id);
      assert.equal(await page.locator("#pane h1").count(), 1, name + " " + id);
    }
    for (const [id, a] of [["60AA", 0x60AA], ["63F8", 0x63F8]]) {
      await select(id);
      await page.waitForSelector("#gridTable");
      assert.equal(await page.locator("#gridTable tbody tr").count(), 20, name + " " + id + ": 20 rows");
      assert.equal(await page.locator("#gridTable tbody tr").first().locator("td").count(), 10, name + " " + id + ": 10 columns");
      assert.equal(await page.evaluate(([a]) => +document.querySelector('#gridTable td[data-r="3"][data-c="4"]').dataset.ra, [a]), a + 34, name + " " + id + ": cell address");
      assert.equal(await page.locator(".spark, .egrSim, .tunePanel, .model").count(), 0, name + " " + id + ": no P13 simulations");
    }

    // a reference of another code family is refused
    await page.setInputFiles("#refIn", path.join(romDir, "P13.bin"));
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => S.ref), null, name + ": P13 reference refused");

    // edit two map cells, undo/redo, download: checksum fixed through 0x3A
    await select("63F8");
    await page.evaluate(() => applyEdits([{a: 0x63F8 + 25, w: 1, v: S.cur[0x63F8 + 25] + 4}, {a: 0x60AA + 7, w: 1, v: S.cur[0x60AA + 7] - 3}], "test"));
    await page.click("#undoBtn"); await page.click("#redoBtn");
    const expected = Buffer.from(img);
    expected[0x63F8 + 25] += 4; expected[0x60AA + 7] -= 3;
    const download = page.waitForEvent("download");
    await page.click("#saveBtn");
    const got = await downloaded(page, await download);
    assert.equal(got.reduce((s, x) => s + x, 0) & 255, 0, name + ": checksum 0");
    expected[0x3A] = (expected[0x3A] - expected.reduce((s, x) => s + x, 0)) & 255;
    assert(got.equals(expected), name + ": only the edited cells and 0x3A change");
  }

  // back to P13: full catalogue, P13 ignition zero
  await page.setInputFiles("#fileIn", path.join(romDir, "P13.bin"));
  await page.waitForFunction(() => S.name === "P13.bin");
  assert.equal(await page.evaluate(() => S.kind), "P13");
  assert.equal(await page.evaluate(() => CATALOG.length), nP13);
  assert.equal(await page.evaluate(() => ignZero(S.cur)), 21);
  assert(!await page.locator("#faults").isDisabled());
  // a corrupted P0L is still refused
  const bad = Buffer.from(fs.readFileSync(path.join(rel, "P0L-G00.bin"))); bad[0x2A81] = 0;
  assert.equal(await page.evaluate(b => checkRom(new Uint8Array(b)) !== null, Array.from(bad)), true);
  assert.deepEqual(errors, []);
  console.log("PASS", editor);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try { for (const e of editors) await check(browser, e); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
