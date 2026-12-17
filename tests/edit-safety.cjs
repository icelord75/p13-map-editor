// Run with: node tests/edit-safety.cjs [romDir]   (default romDir: ../ROM; Playwright, Chromium)
// Edits that must not damage the ROM:
//  - an empty value field or 0/0 never writes (NaN used to be stored as 0);
//  - a number typed into a grid cell keeps its first digit;
//  - a cell opened and left as shown writes nothing, also where the shown value is rounded (mul128, period as rpm);
//  - "+" and "−" change one raw unit; "× %" scales the shown value;
//  - a cell editor left open while another ROM is loaded does not write into the new image;
//  - paste keeps empty cells in place and does not rewrite cells whose text did not change;
//  - the "any address" view survives edits and undo; Ctrl+Z works on a Cyrillic layout.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");

const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const cell = (r, c) => `#gridTable td[data-r="${r}"][data-c="${c}"]`;

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  let checks = 0;
  try {
    const p = await browser.newPage({locale: "ru-RU"}), errors = [];
    p.on("pageerror", e => errors.push(e.message));
    await p.route(/^https?:/, r => r.abort());
    await p.goto(pathToFileURL(path.resolve(__dirname, "../index.html")).href);
    const load = async name => { await p.setInputFiles("#fileIn", path.join(romDir, name)); await p.waitForFunction(n => S.name === n && S.undo.length === 0, name); };
    const open = async id => { await p.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id); };
    const raw = (a, n = 1) => p.evaluate(([a, n]) => n === 1 ? S.cur[a] : Array.from(S.cur.slice(a, a + n)), [a, n]);
    const undoLen = () => p.evaluate(() => S.undo.length);
    const changed = () => p.evaluate(() => { let n = 0; for (let i = 0; i < S.cur.length; i++) if (S.cur[i] !== S.orig[i]) n++; return n; });
    const undoAll = () => p.evaluate(() => { while (S.undo.length) undo(); });
    const paste = text => p.evaluate(text => { const dt = new DataTransfer(); dt.setData("text", text);
      document.querySelector("#gridTable").dispatchEvent(new ClipboardEvent("paste", {clipboardData: dt, bubbles: true, cancelable: true})); }, text);

    await load("P13.bin");

    // ---- no number, no write
    await open("63F8"); await p.waitForSelector("#gridTable");
    await p.click(cell(2, 2)); await p.click(cell(3, 3), {modifiers: ["Shift"]});
    for (const op of ["set", "add", "sub", "pct"]) { await p.fill("#opVal", ""); await p.click(`[data-op="${op}"]`); }
    assert.equal(await changed(), 0, "empty value field writes nothing"); assert.equal(await undoLen(), 0); checks++;
    for (const id of ["2EA4", "2EAC", "35CA"]) {
      if (!await p.evaluate(id => !!CATALOG.find(t => t.id === id), id)) continue;
      await open(id); await p.click('[data-op="interp"]');
      assert.equal(await changed(), 0, `${id}: interpolation of one value writes nothing`);
    }
    checks++;
    assert.equal(await p.evaluate(() => applyEdits([{a: 0x60AA, w: 1, v: NaN}, {a: 0x60AB, w: 1, v: 5}], "x")), false, "a list with NaN is refused as a whole");
    assert.equal(await p.evaluate(() => applyEdits([{a: 0x8000, w: 1, v: 5}, {a: 0x7FFF, w: 2, v: 5}], "x")), false, "nothing past the ROM end");
    assert.equal(await changed(), 0); assert.equal(await undoLen(), 0); checks++;

    // ---- typing a number into a cell
    await open("60AA"); await p.waitForSelector("#gridTable");
    await p.click(cell(0, 0));
    for (const k of ["5", "0", "Enter"]) await p.keyboard.press(k);
    assert.equal(await raw(0x60AA), 50, "typed 50 is 50"); checks++;
    await p.click(cell(1, 1)); for (const k of ["1", "2", "7", "Tab"]) await p.keyboard.press(k);
    assert.equal(await raw(0x60AA + 11), 127, "three digits, Tab commits"); checks++;
    await undoAll();

    // ---- a cell opened and left as shown
    await open("623A"); await p.waitForSelector("#gridTable");
    const lossy = await p.evaluate(() => { const t = CATALOG.find(x => x.id === "623A"), out = [];
      for (let i = 0; i < t.n; i++) { const v = S.cur[t.a + i]; if (Math.round(toRaw(t, parseFloat(disp(t, v)))) !== v) out.push(i); } return out; });
    assert.ok(lossy.length > 0, "the stock map has cells whose shown value is rounded");
    for (const i of lossy) {
      const r = Math.floor(i / 10), c = i % 10;
      await p.click(cell(r, c)); await p.keyboard.press("F2"); await p.keyboard.press("Enter");
      await p.dblclick(cell(r, c)); await p.click(cell((r + 3) % 11, c));
    }
    assert.equal(await changed(), 0, "F2+Enter and double click + click away write nothing"); assert.equal(await undoLen(), 0); checks++;
    // the whole map copied as shown and pasted back
    const shown = await p.evaluate(() => { const t = CATALOG.find(x => x.id === "623A"); const rows = [];
      for (let r = 0; r < 11; r++) { const row = []; for (let c = 0; c < 10; c++) row.push(disp(t, S.cur[t.a + r * 10 + c])); rows.push(row.join("\t")); } return rows.join("\r\n"); });
    await p.click(cell(0, 0)); await paste(shown);
    assert.equal(await changed(), 0, "paste of the shown values writes nothing"); checks++;
    await paste(shown.replace(/\./g, ","));
    assert.equal(await changed(), 0, "the same with decimal commas"); checks++;
    // period table shown as rpm: a click and a click away
    await open("6000");
    const per = await raw(0x6000, 40);
    const tds = await p.$$("#pane table.pts td.ed");
    assert.ok(tds.length >= 40, "6000: period and rpm cells");
    for (let i = 0; i < tds.length; i++) { await (await p.$$("#pane table.pts td.ed"))[i].click(); await p.keyboard.press("Enter"); }
    assert.deepEqual(await raw(0x6000, 40), per, "6000: opening rpm and period cells writes nothing"); assert.equal(await undoLen(), 0); checks++;

    // ---- + and − : one raw unit; × % : the shown value
    await open("623A"); await p.waitForSelector("#gridTable");
    await p.click(cell(1, 1)); const m0 = await raw(0x623A + 11);
    await p.keyboard.press("+"); assert.equal(await raw(0x623A + 11), m0 + 1, "+ is one raw unit (mul128)");
    await p.keyboard.press("-"); await p.keyboard.press("-"); assert.equal(await raw(0x623A + 11), m0 - 1, "− is one raw unit"); checks++;
    await undoAll();
    await open("63F8"); await p.waitForSelector("#gridTable");
    await p.click(cell(1, 1)); const d0 = await raw(0x63F8 + 11);
    await p.keyboard.press("+"); assert.equal(await raw(0x63F8 + 11), d0 + 1, "+ is one raw unit (deg)"); checks++;
    // the toolbar still works in shown units
    await p.fill("#opVal", "1"); await p.click('[data-op="add"]');
    assert.equal(await raw(0x63F8 + 11), d0 + 1 + 4, "toolbar +1° is 4 raw units"); checks++;
    await undoAll();
    if (await p.evaluate(() => { const t = CATALOG.find(x => x.id === "5297"); return !!t && t.u === "rpmb"; })) {
      await open("5297");
      const before = await p.evaluate(() => { const t = CATALOG.find(x => x.id === "5297"); return layout(t).pts.map(q => rpmB(S.cur[q.y.a])); });
      await p.fill("#opVal", "10"); await p.click('[data-op="pct"]');
      const after = await p.evaluate(() => { const t = CATALOG.find(x => x.id === "5297"); return layout(t).pts.map(q => rpmB(S.cur[q.y.a])); });
      before.forEach((v, i) => assert.ok(Math.abs(after[i] / v - 1.1) < 0.02 || after[i] >= 7900, `5297 point ${i}: ${v} → ${after[i]} rpm is +10 %`)); checks++;
      await undoAll();
    }

    // ---- paste: empty cells keep their place; an open cell editor is left alone
    await open("60AA"); await p.waitForSelector("#gridTable");
    const row0 = await raw(0x60AA, 10);
    await p.click(cell(0, 0)); await paste("11\t\t33\n\t44");
    assert.deepEqual((await raw(0x60AA, 3)), [11, row0[1], 33], "11, empty, 33"); assert.equal(await raw(0x60AA + 11), 44, "second row, second column");
    assert.equal(await raw(0x60AA + 10), await p.evaluate(() => S.orig[0x60AA + 10])); checks++;
    await undoAll();
    await p.click(cell(19, 9)); await paste("1\t2\n3\t4");
    assert.equal(await changed(), 1, "a paste at the corner writes one cell"); checks++;
    await undoAll();

    // ---- a cell editor left open while another ROM is loaded
    const other = fs.readdirSync(romDir).filter(n => /^P13.*\.bin$/i.test(n) && n !== "P13.bin")
      .find(n => { const b = fs.readFileSync(path.join(romDir, n)), a = fs.readFileSync(path.join(romDir, "P13.bin")); return b.length === 0x8000 && b[0x60AA + 44] !== a[0x60AA + 44]; }) || "Ab0VE_P13.bin";
    await p.click(cell(4, 4)); await p.keyboard.press("F2"); await p.keyboard.type("77");
    await p.setInputFiles("#fileIn", path.join(romDir, other)); await p.waitForFunction(n => S.name === n, other);
    assert.equal(await changed(), 0, "grid editor: the new image is untouched"); assert.equal(await undoLen(), 0); checks++;
    await p.evaluate(() => openHex(0x7FF0));
    await p.click('#pane td[data-a="32754"]'); await p.keyboard.type("5A");
    await p.setInputFiles("#fileIn", path.join(romDir, "P13.bin")); await p.waitForFunction(() => S.name === "P13.bin");
    assert.equal(await changed(), 0, "hex editor: the new image is untouched"); assert.equal(await undoLen(), 0); checks++;

    // ---- the "any address" view
    await p.evaluate(() => openHex(0x0100));
    const kids = () => p.evaluate(() => document.querySelector("#pane").children.length);
    assert.ok(await kids() >= 3);
    await p.click('#pane td[data-a="256"]'); await p.keyboard.type("5A"); await p.keyboard.press("Enter");
    assert.equal(await raw(0x100), 0x5A); assert.ok(await kids() >= 3, "the view stays after an edit");
    await p.evaluate(() => undo()); assert.ok(await kids() >= 3, "and after undo"); assert.ok(await p.$('#pane td[data-a="256"]'));
    await p.evaluate(() => redo()); assert.ok(await kids() >= 3, "and after redo"); checks++;
    await undoAll();
    await p.evaluate(() => openHex(0x7FF0));
    await p.click('#pane td[data-a="32752"]'); await p.keyboard.type("11"); await p.keyboard.press("Enter");
    const n1 = await undoLen();
    await p.evaluate(() => [...document.querySelectorAll("#pane button")].find(b => /Сбросить эту таблицу/.test(b.textContent)).click());
    assert.equal(await changed(), 0, "reset of the last 16 bytes");
    assert.ok(await p.evaluate(() => S.undo.every(u => u.rec.every(([a, o, n]) => a < 0x8000 && Number.isInteger(o) && Number.isInteger(n)))), "undo records stay inside the ROM");
    assert.equal(await undoLen(), n1 + 1); checks++;
    await undoAll();

    // ---- hot keys
    await open("60AA"); await p.waitForSelector("#gridTable");
    await p.evaluate(() => applyEdits([{a: 0x60AA, w: 1, v: 1}], "x"));
    const key = (k, code, extra = {}) => p.evaluate(([k, code, extra]) => document.body.dispatchEvent(new KeyboardEvent("keydown", {key: k, code, ctrlKey: true, bubbles: true, cancelable: true, ...extra})), [k, code, extra]);
    await key("я", "KeyZ"); assert.equal(await undoLen(), 0, "Ctrl+Я undoes");
    await key("н", "KeyY"); assert.equal(await undoLen(), 1, "Ctrl+Н redoes");
    await key("z", "KeyW"); assert.equal(await undoLen(), 0, "Ctrl+Z by the letter on a layout that moves it");
    await key("Я", "KeyZ", {shiftKey: true}); assert.equal(await undoLen(), 1, "Ctrl+Shift+Я redoes"); checks++;
    await undoAll();

    assert.deepEqual(errors, [], "no page errors");
    console.log(`PASS edit-safety: ${checks} checks (P13.bin, ${other})`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
