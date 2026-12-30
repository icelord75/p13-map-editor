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

// asm662 builds of the P0L mailbox (G50 hook) and of the code clear by ignition cycles (G50 and G10), when oki66k-tools is next to the project
let asmBuild = null;
const cclBuild = {};
{
  const asm = path.join(__dirname, "..", "..", "oki66k-tools", "src", "asm", "asm662");
  const src = path.join(__dirname, "..", "docs", "patches", "mailbox_p0l.asm");
  if (fs.existsSync(asm)) {
    const out = path.join(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mbox0-")), "m.bin");
    require("node:child_process").execFileSync(asm, ["-m", "66911", src, out]);
    asmBuild = fs.readFileSync(out);
    assert.deepEqual([...asmBuild.subarray(0x0BEC, 0x0BEF)], [0x32, 0x00, 0x69]);
    const ccl = fs.readFileSync(path.join(__dirname, "..", "docs", "patches", "ignition_code_clear_p0l.asm"), "utf8");
    const g10src = ccl.replace(/^CCL_CLEAR(\s+)EQU(\s+)04941h/m, "CCL_CLEAR$1EQU$204b3ah").replace(/^CCL_RUNJ(\s+)EQU(\s+)0109ah/m, "CCL_RUNJ$1EQU$201081h")
      .replace("org 089bh", "org 08adh").replace("org 0fefh", "org 0fcdh");
    assert.notEqual(g10src, ccl);
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "ccl0-"));
    fs.writeFileSync(path.join(dir, "g10.asm"), g10src);
    for (const [b, src] of [["G50", path.join(__dirname, "..", "docs", "patches", "ignition_code_clear_p0l.asm")], ["G10", path.join(dir, "g10.asm")]]) {
      const out = path.join(dir, b + ".bin");
      require("node:child_process").execFileSync(asm, ["-m", "66911", src, out]);
      cclBuild[b] = fs.readFileSync(out);
    }
  } else console.log("oki66k-tools not found — asm662 comparison skipped");
}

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
    const all = await page.evaluate(() => CATALOG.map(t => ({id: t.id, a: t.a, n: t.n, p13: t.p13a, bytes: t.bytes || null, feat: !!t.feat})));
    const cat = all.filter(t => !t.feat), feats = all.filter(t => t.feat).map(t => t.id).sort();
    assert.equal(cat.length, 159, name + ": 13 main maps + 146 calibrations");
    assert.deepEqual(feats, (g10 ? ["52DF", "AFTER", "C43", "CCL", "CEL", "CRC", "MBOX", "EGR", "O2", "TRANSIENT", "VMAX", "PHASE", "RATIO"] : ["52DF", "AFTER", "C43", "CCL", "CEL", "CRC", "ELD", "MBOX", "EGR", "O2", "TRANSIENT", "VMAX", "PHASE", "RATIO"]).sort(), name + ": quick settings ported to P0L");
    for (const id of MAIN) assert(cat.some(t => t.id === id && t.p13 === t.a), name + " " + id);
    // no high-cam table; "hi" on a point table (5094, 50B0) means high load and is kept, on a row or map it would mean the empty axis 0x6028
    assert.equal(await page.evaluate(() => CATALOG.filter(t => !t.feat && HICAM.has(String(t.p13a.toString(16).toUpperCase().padStart(4, "0"))) || !t.feat && (t.hi && ["row", "grid", "grid11"].includes(t.f))).length), 0);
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
    assert(await page.locator("#faults").isDisabled(), name + ": simulation of the P13 code");
    for (const id of ["bench", "passport", "liveBtn", "ecuBtn"]) assert(!await page.locator("#" + id).isDisabled(), name + " " + id);
    // passport: only the passport, the run of the P0L code (tests/p0l-panel.cjs) and the check, 5-byte variants of P0L
    await page.click("#passport");
    assert.deepEqual(await page.locator("#romTools nav button").allInnerTexts(), ["Паспорт", "Прогон кода", "Проверка"], name);
    const pass = await page.locator("#romTools section").innerText();
    assert(pass.includes("P0L " + (g10 ? "G10" : "G50")) && pass.includes(g10 ? "03 20 08 0C 89" : "03 20 08 04 89"), name + ": " + pass.slice(0, 200));
    assert(pass.includes(g10 ? "N7Y9501L" : "N7Y9403G") && pass.includes(g10 ? "MAR 23,1995" : "FEB 18,1993") && pass.includes("Satoru Ohtsuka"), name + ": Honda text block");
    await page.locator("#romTools nav button", {hasText: "Проверка"}).click();
    assert.equal(await page.locator("#romTools h3").first().innerText(), "Проверка пройдена", name);
    await page.evaluate(() => document.querySelector("#romTools").close());

    // axes straight from the ROM bytes: 20 periods at 0x6000 (500…8012 rpm), 10 load columns at 0x6050
    const want = Array.from({length: 20}, (_, i) => Math.round(1875000 / img.readUInt16LE(0x6000 + 2 * i)));
    const axis = (await page.evaluate(() => rpmAxis(S.cur, false))).map(Math.round);
    assert.deepEqual(axis, want, name + ": rpm axis");
    assert.equal(axis[0], 500); assert.equal(axis[19], 8013);
    // warm idle 750 rpm, MAP 28 kPa -> ignition map ≈ 93 -> zero 29 (P13 rule would give 0x63F8 − 64 = 27)
    assert.equal(await page.evaluate(() => ignZero(S.cur)), 29, name + ": ignition zero");

    for (const {id} of all) {
      await select(id);
      assert.equal(await page.locator("#pane h1").count(), 1, name + " " + id);
    }
    for (const [id, a] of [["60AA", 0x60AA], ["63F8", 0x63F8]]) {
      await select(id);
      await page.waitForSelector("#gridTable");
      assert.equal(await page.locator("#gridTable tbody tr").count(), 20, name + " " + id + ": 20 rows");
      assert.equal(await page.locator("#gridTable tbody tr").first().locator("td").count(), 10, name + " " + id + ": 10 columns");
      assert.equal(await page.evaluate(([a]) => +document.querySelector('#gridTable td[data-r="3"][data-c="4"]').dataset.ra, [a]), a + 34, name + " " + id + ": cell address");
      assert.equal(await page.locator(".spark, .egrSim, .model").count(), 0, name + " " + id + ": no P13 simulations");
      assert.equal(await page.locator(".tunePanel").count(), id === "60AA" ? 1 : 0, name + " " + id + ": autotune under the fuel map");
    }

    // quick settings on P0L code: stock state, then patches with P0L targets, undo back to stock
    const st = () => page.evaluate(() => [crcState(S.cur).allOff, c29State(S.cur), celOk(S.cur), hex(celMask(S.cur), 8)].join());
    assert.equal(await st(), "false,on,true,1431FBFD", name + ": stock quick settings");
    const crcOff = g10 ? {0x0978: [0xCB], 0x0CA2: [0x03, 0xB6, 0x0C, 0x00]} : {0x0966: [0xCB], 0x0C90: [0x03, 0xA4, 0x0C, 0x00]};
    const c43Off = g10 ? {0x15E4: [0xCB, 0x2A]} : {0x15EF: [0xCB, 0x2A]};
    await page.evaluate(([c, k]) => { applyEdits(Object.entries({...c, ...k}).flatMap(([a, v]) => v.map((x, i) => ({a: +a + i, w: 1, v: x}))), "t");
      applyEdits(celEdits(celMask(S.cur) & ~1), "t"); }, [crcOff, c43Off]);
    assert.equal(await st(), "true,off,true,1431FBFC", name + ": checksum check and code 43 off, O2 code off the lamp");
    for (const id of ["CRC", "C43", "CEL"]) { await select(all.find(t => t.id === id).id); assert.equal(await page.locator(".p0lFeat").count(), 1, name + " " + id); }
    await page.evaluate(() => { while (S.undo.length) undo(); });
    assert.equal(await st(), "false,on,true,1431FBFD", name + ": back to stock");
    if (!g10) assert.equal(await page.evaluate(() => [hex(CFGM.a), eldState(S.cur), JSON.stringify(eldCfg(S.cur))].join()), "0F34,on,{\"on\":0,\"off\":1}", name + ": ELD mask in G50 (stock variant 7 has no ELD bit)");
    // mailbox datalog on P0L: hook in the background-loop NOPs, code = asm662 build of docs/patches/mailbox_p0l.asm
    const mb = await page.evaluate(() => ({st: mboxState(S.cur), site: MBOX.site.a, code: MBOX.code, body: MBOX.body, items: MBOX.items}));
    assert.equal(mb.st, "off", name + ": stock has no mailbox");
    assert.equal(mb.site, g10 ? 0x0BFE : 0x0BEC, name);
    assert.deepEqual([...img.subarray(mb.site, mb.site + 6)], [0, 0, 0, 0, 0, 0], name + ": six NOPs at the hook");
    assert(img.subarray(0x6900, 0x6C00).every(x => x === 255), name + ": code and windows are free");
    if (asmBuild) {
      assert.deepEqual([...asmBuild.subarray(0x6900, 0x6900 + mb.body.length)], mb.body, name + ": editor bytes = asm662 build");
      mb.items.forEach(([ram], i) => assert.equal(asmBuild[0x6980 + i] | asmBuild[0x69C0 + i] << 8, ram));
    }
    // items are the RAM pointers of the P0L parameter table (PID 0x26 is a subroutine there: RAM 0x242)
    for (const [ram, pid] of mb.items) if (pid !== 0x26) assert.equal(img.readUInt16LE(0x7BF0 + 2 * pid), ram, name + " PID " + pid);
    await page.evaluate(() => applyEdits(mboxEdits(true), "mbox"));
    assert.equal(await page.evaluate(() => mboxState(S.cur)), "on");
    assert.deepEqual(await page.evaluate(a => Array.from(S.cur.slice(a, a + 3)), mb.site), [0x32, 0x00, 0x69]);
    await page.evaluate(() => { while (S.undo.length) undo(); });

    // code clear by ignition cycles on P0L: stock off; editor bytes = asm662 build; install with N = 5 sets both hooks
    const cc = await page.evaluate(() => ({st: cclState(S.cur), sites: CCL.sites, code: CCL.code, body: CCL.body}));
    assert.equal(cc.st, "off", name + ": CCL stock");
    for (const x of cc.sites) assert.deepEqual([...img.subarray(x.a, x.a + x.on.length)], x.on, name + " hook " + x.a.toString(16));
    assert(img.subarray(0x6C00, 0x6C40).every(v => v === 255), name + ": CCL code area is free");
    const cb = cclBuild[g10 ? "G10" : "G50"];
    if (cb) {
      assert.deepEqual([...cb.subarray(cc.code, cc.code + cc.body.length)], cc.body, name + ": CCL bytes = asm662 build");
      for (const x of cc.sites) assert.deepEqual([...cb.subarray(x.a, x.a + x.off.length)], x.off, name + ": CCL hook = asm662 build");
    }
    await select("CCL");
    await page.evaluate(() => { const ed = []; for (const x of CCL.sites) x.off.forEach((v, i) => ed.push({a: x.a + i, w: 1, v}));
      CCL.body.forEach((v, i) => ed.push({a: CCL.code + i, w: 1, v: i === CCL.nIdx ? 5 : v})); applyEdits(ed, "ccl"); });
    assert.equal(await page.evaluate(() => cclState(S.cur)), "on", name + ": CCL installed");
    assert.equal(await page.evaluate(() => S.cur[CCL.code + CCL.nIdx]), 5);
    await page.evaluate(() => { while (S.undo.length) undo(); });

    // a panel through its form: after-start decay, the slow step 0x2B3A of P13 is 0x28B3 / 0x293B here
    await select("AFTER");
    const slow = g10 ? 0x293B : 0x28B3;
    assert.equal(await page.locator("#AFTER-" + slow.toString(16).toUpperCase()).inputValue(), String(img.readUInt16LE(slow)), name + ": AFTER reads P0L bytes");
    await page.fill("#AFTER-" + slow.toString(16).toUpperCase(), "512"); await page.click("form button[type=submit]");
    assert.equal(await page.evaluate(a => S.cur[a] | S.cur[a + 1] << 8, slow), 512, name + ": AFTER writes P0L bytes");
    await page.evaluate(() => { while (S.undo.length) undo(); });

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
  // P0C-Q00 and P0J-M51 (HondaOLD archive, 30.12.2026): the same program N7Y9403G as P0L-G00 with other calibrations and
  // 37 / 100 changed code bytes below 0x5000. They open as G50 with the G00 catalogue; the code run refuses them (hash differs).
  await page.setInputFiles("#fileIn", path.join(rel, "P0L-G00.bin"));
  await page.waitForFunction(() => S.name === "P0L-G00.bin");
  const g00ids = await page.evaluate(() => CATALOG.map(t => t.id).join());
  for (const [name, variants] of [["P0C-Q00.bin", [11]], ["P0J-M51.bin", [4, 8]]]) {
    const file = path.join(rel, name);
    if (!fs.existsSync(file)) continue;
    await page.setInputFiles("#fileIn", file);
    await page.waitForFunction(n => S.name === n, name);
    assert.equal(await page.locator("#pane .msg.err").count(), 0, name + ": opens");
    const r = await page.evaluate(() => ({kind: S.kind, build: p0lBuild(S.cur), ids: CATALOG.map(t => t.id).join(), variants: boardInfo(S.cur).variants, run: p0lRun(S.cur)?.known}));
    assert.deepEqual([r.kind, r.build, r.ids === g00ids, r.variants, r.run], ["P0L", "G50", true, variants, false], name);
  }
  // P2E-900 (JDM Odyssey, N7Y9501F): G10 code, but the board variants are at 0x7E10 (16, as in G50), read from the operand
  // of ADD X1,#imm at 0x0F12. Variant 13 has no VTEC; the M/T pairs of 0x57F9…0x57FF are FF (A/T only) and raise no warning.
  if (fs.existsSync(path.join(rel, "P2E-900.bin"))) {
    await page.setInputFiles("#fileIn", path.join(rel, "P2E-900.bin"));
    await page.waitForFunction(() => S.name === "P2E-900.bin");
    assert.equal(await page.locator("#pane .msg.err").count(), 0, "P2E-900: opens");
    const r = await page.evaluate(() => { const b = S.cur, bi = boardInfo(b), t = CATALOG.find(t => t.p13a === 0x6CFF);
      return {kind: S.kind, build: p0lBuild(b), key: p0lCatalogKey(b), cfg: bi.cfg, variants: bi.variants, vtec: bi.vtec, t: [t.a, t.n], warn: inspectRom(b), run: p0lRun(b)?.known}; });
    assert.deepEqual(r, {kind: "P0L", build: "G10", key: "G10_7E10", cfg: 0x7E10, variants: [13], vtec: false, t: [0x7E10, 80], warn: [], run: false});
    // the same image with the operand pointing at 0x7B50 is read as a stock G10 table again
    const g = await page.evaluate(() => { const b = S.cur.slice(); b[0x0F14] = 0x50; b[0x0F15] = 0x7B; return [p0lCatalogKey(b), boardInfo(b).cfg]; });
    assert.deepEqual(g, ["G10", 0x7B50]);
  }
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
