// Run with node tests/p0l.cjs /path/to/ROM [editor.html ...]. ROMs stay local; P0L images are in ROM/related-code.
// P0L (Accord F20, 37820-P0L-G50 and G10): same main map block 0x6000–0x67FF as P13 (matched by the code that reads it),
// no VTEC (high-cam tables are FF). The editor recognises both builds, shows only the main maps, hides what
// depends on P13 code and RAM, takes the ignition zero from the warm idle point, and saves with a fixed checksum.
// Calibrations outside the main block come from P0L_ADDR (P13 id → P0L-G50 address, G10 shifts in P0L_G10).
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
const MAIN = ["6000", "6050", "605A", "606E", "60AA", "623A", "62A8", "63F2", "63F8", "64C0", "652E", "6740", "67AE"];
// P13 id → [G50, G10] address and a value check: rev limiter in the code and in the table, dwell axis, ΔTPS, schedule
const SPOT = {"0C21": [0x0BBB, 0x0BCD], "5403": [0x5A9F, 0x5A9F], "502C": [0x562C, 0x562C], "5310": [0x5979, 0x5979],
  "57C3": [0x5E6C, 0x5E76], "5736": [0x5E4D, 0x5E57], "2EAC": [0x2BEB, 0x2C73],
  // checked by the RAM each table writes: four ECT tables 0x142…0x145 = P13 0x17A…0x17D (no 0x51F9), IAT tables swapped
  "51C1": [0x5801, 0x5801], "51EB": [0x582B, 0x582B], "5207": [0x5839, 0x5839], "5803": [0x56CE, 0x56CE], "580D": [0x56C4, 0x56C4],
  "5547": [0x5BD7, 0x5BD7], "6902": [0x5CA6, 0x5CA6], "6C4F": [0x7D70, 0x7D70]};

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
    const g10 = name.includes("G10") ? 1 : 0;
    const cat = await page.evaluate(() => CATALOG.map(t => ({id: t.id, a: t.a, n: t.n, p13: t.p13a, bytes: t.bytes || null})));
    assert.equal(cat.length, 159, name + ": 13 main maps + 146 calibrations");
    for (const id of MAIN) assert(cat.some(t => t.id === id && t.p13 === t.a), name + " " + id);
    // no high-cam table; "hi" on a point table (5094, 50B0) means high load and is kept, on a row or map it would mean the empty axis 0x6028
    assert.equal(await page.evaluate(() => CATALOG.filter(t => t.feat || HICAM.has(String(t.p13a.toString(16).toUpperCase().padStart(4, "0"))) || (t.hi && ["row", "grid", "grid11"].includes(t.f))).length), 0);
    assert.equal(new Set(cat.map(t => t.id)).size, cat.length, name + ": unique ids");
    for (const t of cat) {
      assert(t.a + t.n <= 0x8000 && t.p13 != null, name + " " + t.id);
      if (t.a >= 0x5000) assert(!img.subarray(t.a, t.a + t.n).every(x => x === 255), name + " " + t.id + ": not an empty (FF) table"); // code operands: FF = speed limiter off
      if (t.bytes) assert(t.bytes.every(b => b >= t.a && b < t.a + t.n), name + " " + t.id + ": bytes inside the table");
    }
    for (const [p13, at] of Object.entries(SPOT)) {
      const t = cat.find(x => x.p13 === parseInt(p13, 16));
      assert(t, name + ": " + p13); assert.equal(t.a, at[g10], name + ": " + p13 + " address");
    }
    assert.equal(img.readUInt16LE(SPOT["0C21"][g10]), 298, name + ": rev limiter resume in code = 6292 rpm");
    assert.equal(img.readUInt16LE(0x5A9F), 298, name + ": rev limiter table");
    assert.deepEqual([...img.subarray(0x562C, 0x5630)], [255, 28, 254, 29], name + ": dwell voltage axis as P13");
    assert.equal(img[SPOT["2EAC"][g10]], 255, name + ": speed limiter off");
    assert(!cat.some(t => t.p13 === 0x51F9), name + ": no counterpart of 0x51F9 in P0L");
    assert.equal(cat.find(t => t.p13 === 0x5413).n, 20, name + ": coding-step table one word shorter");
    const pills = await page.locator("#pills .pill").allInnerTexts();
    assert(pills.includes("P0L · без VTEC · без контроля детонации"), name + ": " + pills.join(" | "));
    // board coding: 5-byte variants (G50 0x7E10 ×16, G10 0x7B50 ×32), stock coding allows one variant (G50 7, G10 15)
    const bi = await page.evaluate(() => { const b = boardInfo(S.cur); return {v: b.variants, vtec: b.vtec, knock: b.knock, cfg: b.cfg}; });
    assert.deepEqual(bi, {v: [g10 ? 15 : 7], vtec: false, knock: false, cfg: g10 ? 0x7B50 : 0x7E10}, name);
    assert.equal(cat.find(t => t.p13 === 0x6CFF).n, g10 ? 160 : 80, name + ": variant table size");
    assert.equal(cat.find(t => t.p13 === 0x6D56).a, 0x7E62, name);
    // forced variant through 0x7FF1 = 0, 0x7FF2; a VTEC variant (byte 3 bit 0) turns VTEC on
    const forced = await page.evaluate(([cfg]) => { const b = S.cur.slice(); b[0x7FF1] = 0; b[0x7FF2] = 3; b[cfg + 5 * 3 + 3] |= 1; const x = boardInfo(b); return [x.variants, x.vtec]; }, [bi.cfg]);
    assert.deepEqual(forced, [[3], true], name + ": 0x7FF2 variant");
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

    for (const {id} of cat) {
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
    // a calibration through its editor: rev limiter second threshold (words) 284 → 280
    await select("5AA3");
    await page.evaluate(() => applyEdits([{a: 0x5AA3, w: 2, v: 280}], "test"));
    assert.equal(await page.evaluate(() => diffCount(S.cur, S.orig, CATALOG.find(t => t.id === "5AA3"))), 1);
    await page.click("#undoBtn"); await page.click("#redoBtn");
    const expected = Buffer.from(img);
    expected[0x63F8 + 25] += 4; expected[0x60AA + 7] -= 3; expected.writeUInt16LE(280, 0x5AA3);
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
