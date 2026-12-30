// Run with: node tests/fuel-range.cjs [romDir]   (default ../ROM; Playwright, Chromium)
// Fuel maps as the ECU code really uses them, on the interpreter (okiSlice) and in the editor:
//  - when the map is in use: fuelMapOn never says «yes» where 2BC3–2C89 leaves the enrichment mode off;
//  - extended range: same fuel right after switching on (never leaner), more than ×1.375 possible, exact way back;
//  - other injectors: the code at 48F6 gives pulse × factor / 512, exact way back, cranking words rescaled;
//  - refused edits: load axis, throttle closing multipliers; RPM byte 255;
//  - new panels, board jumpers, warnings about files saved by CROME;
//  - Live: maps wait for the ignition together with the code they belong to.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const {loadEditor} = require("../tools/editor-defs.cjs");

const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  let checks = 0;
  const ok = (v, m) => { assert.ok(v, m); checks++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
  try {
    const p = await browser.newPage({locale: "ru-RU"}), errors = [];
    p.setDefaultTimeout(8000);
    p.on("pageerror", e => errors.push(e.message));
    await p.route(/^https?:/, r => r.abort());
    await p.goto(pathToFileURL(path.resolve(__dirname, "../index.html")).href);
    const load = async name => { await p.setInputFiles("#fileIn", path.join(romDir, name)); await p.waitForFunction(n => S.name === n && !S.undo.length, name); };
    const open = async id => p.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id);
    const names = fs.readdirSync(romDir).filter(n => /\.bin$/i.test(n) && fs.statSync(path.join(romDir, n)).size === 32768);
    let p13 = 0;
    for (const name of names) {
      await load(name);
      const r = await p.evaluate(() => {
        const b = S.cur;
        if (S.kind === "P0L") return null;
        const bad = (ok, m) => { if (!ok) throw Error(S.name + " " + m); };
        // ---- when the map is in use: run 2BC3–2C89 until the counters settle, warm engine
        const f = fuelInfo(b), vs = boardVariants(b), points = {on: 0, off: 0, tps: 0};
        const enriched = (img, v, rpmB, load, tps, ect = 35) => {
          const m = altStart(); 
          m[0x11f] = img[SPD.cfg + 4 * v + 1]; m[0xd9] = ect; m[0xd8] = ect;
          m[0x178] = load; m[0x179] = rpmB; m[0x1ab] = 0; m[0xab] = tps; m[0x1e5] = 0; m[0x1d9] = 255; m[0x115] = 0;
          for (let k = 0; k < 3; k++) { m[0x1e5] = 0; okiSlice(img, m, 0x2bc3, 0x2c8a, 0x100, -1, null, {}); }
          return !!(m[0x11c] & 0x20);
        };
        for (const rpm of [1100, 1600, 2500, 3300, 4200, 5500, 6900]) for (const load of [40, 100, 150, 190, 225, 252]) for (const tps of [40, 90, 120, 160, 200, 250]) {
          const says = fuelMapOn(f, b, rpm, load, tps), real = vs.map(v => enriched(b, v, rpmToB(rpm), load, tps));
          if (says) bad(real.every(Boolean), `fuelMapOn says yes, the code says no: ${[rpm, load, tps]} ${real}`);
          points[says ? "on" : "off"]++;
          if (says && load < 100) points.tps++;
          // far below both thresholds nothing switches it on
          // (Ab0VE and FAST-TRACK have FF in place of table 5277, read only by the variants with bit 0x20: skipped)
          if (load === 40 && tps === 40 && rpm < 5000 && !(f.var5 && b[0x5277 + 14])) bad(real.every(x => !x), "enrichment at light load " + rpm);
        }
        bad(points.on > 20 && points.off > 20, "both answers met " + JSON.stringify(points));
        bad((points.tps > 0) === f.tpsAlone, "throttle alone: " + points.tps + " " + f.tpsAlone);

        // ---- extended range on the interpreter
        const factor = (img, ve) => { const m = altStart(); m[0x11c] = 0xa0; m[0x1dc] = 1; m[0x2b4] = 0; m[0x17b] = 64; m[0x199] = 128;
          return okiSlice(img, m, 0x2d0b, 0x2db5, 0x100, -1, null, {a: ve, usp: 0x280}).a; };
        const off = b.slice(), rows = fuelxRows(b);
        bad(fuelxState(off) === "off", "stock state");
        const put = (img, list) => { for (const e of list) { img[e.a] = e.v & 255; if (e.w === 2) img[e.a + 1] = e.v >> 8; } };
        const on = off.slice(); put(on, fuelxEdits(on, off, true));
        bad(fuelxState(on) === "on" && on[0x6921] === 255, "on");
        for (const m0 of FUEL_MAPS) for (let a = m0; a < m0 + 200; a++) {
          const x = factor(off, off[a]), y = factor(on, on[a]);
          bad(y >= x && y <= Math.max(x + 1, 96), `cell ${a.toString(16)} ${off[a]}→${on[a]}: factor ${x}→${y}`);
        }
        // between cells: never leaner by more than one unit
        for (const m0 of FUEL_MAPS) for (let i = 0; i < 199; i++) if (i % 10 < 9) for (const w of [.25, .5, .75]) {
          const v = img => Math.trunc(img[m0 + i] + (img[m0 + i + 1] - img[m0 + i]) * w);
          bad(factor(on, v(on)) >= factor(off, v(off)) - 1, "between cells " + i);
        }
        bad(factor(off, 255) === 88 && factor(on, 255) === 255 && factor(on, 60) === factor(off, 100), "ceiling 88 → 255, floor the same");
        const back = on.slice(); put(back, fuelxEdits(back, off, false));
        bad(back.every((v, i) => v === off[i]), "exact way back");
        const ed = on.slice(); ed[0x60AA + 57] = 100; put(ed, fuelxEdits(ed, off, false));
        bad(ed[0x60AA + 57] === 200 && ed[0x60AA + 56] === off[0x60AA + 56], "an edited cell is doubled, the others are stock");

        // ---- knock retard from 7 units: row multipliers 6A77/6A8B, then the same limit (stopped the bench before)
        for (const high of [0, 1]) for (const ret of [0, 6, 7, 13, 20]) for (const row of [0, 7, 18]) for (const fr of [0, 30000, 65535]) for (const ve of [140, 176, 220]) {
          const m = altStart(); Object.assign(m, {0x11c: 0xa0, 0x11d: high ? 2 : 0, 0x1dc: 1, 0x17b: 64, 0x199: 128, 0x2b4: -ret & 255, 0xee: row, 0xef: row, 0xca: fr, 0xcc: fr});
          const got = okiSlice(off, m, 0x2d0b, 0x2db5, 0x100, -1, null, {a: ve, usp: 0x280}).a, t = (high ? 0x6a8b : 0x6a77) + row;
          const k = Math.trunc((off[t] * fr + off[t + 1] * (65536 - fr)) / 65536), want = Math.min(88, ret >= off[0x2d77] ? Math.floor((ve >> 1) * k * 2 / 256) : ve >> 1);
          bad(Math.abs(got - want) <= 1, `retard ${[high, ret, row, fr, ve]}: ${got}, expected ${want}`);
        }

        // ---- injectors on the interpreter: 48F6–490E with base pulse in A
        const pulse = (img, a, trim) => { const m = altStart(); m[0x184] = trim; return okiSlice(img, m, 0x48f5, 0x490c, 0x100, -1, null, {er3: a}).a; };
        const inj = off.slice(); put(inj, injEdits(inj, off, 256, true));
        bad(injFactor(off) === null && injFactor(inj) === 256, "factor read back");
        for (let i = 0; i < 7; i++) { const o = rd(off, 0x537b + 3 * i, 2); bad(Math.abs(rd(inj, 0x537b + 3 * i, 2) - o / 2) <= .5 && inj[0x537a + 3 * i] === off[0x537a + 3 * i], "cranking " + i); }
        put(inj, injEdits(inj, off, 400, true)); put(inj, injEdits(inj, off, null, true));
        bad(inj.every((v, i) => v === off[i]), "injectors: exact way back after two changes");
        // set without the cranking pulses: stock pulses stay stock on the way back and can still be brought to the factor
        const nc = off.slice(); put(nc, injEdits(nc, off, 294, false)); const nc2 = nc.slice();
        put(nc, injEdits(nc, off, null, true)); bad(nc.every((v, i) => v === off[i]), "injectors without cranking: way back");
        put(nc2, injEdits(nc2, off, 294, true)); bad(rd(nc2, 0x537b, 2) === Math.round(rd(off, 0x537b, 2) * 294 / 512), "injectors: cranking added later");
        // any order of changes with and without the cranking pulses: they belong to another factor than the code, one word edited by hand
        const w0 = z => rd(z, 0x537b, 2), first = w0(off), mix = off.slice();
        put(mix, injEdits(mix, off, 256, true)); put(mix, injEdits(mix, off, 393, false)); const mix2 = mix.slice();
        put(mix, injEdits(mix, off, null, true)); bad(mix.every((v, i) => v === off[i]), "injectors: 256 with cranking, 393 without, way back");
        put(mix2, injEdits(mix2, off, null, false)); put(mix2, injEdits(mix2, off, 256, true)); bad(w0(mix2) === Math.round(first / 2), "injectors: not scaled twice " + w0(mix2));
        const own = off.slice(); own[0x537e] = 100; own[0x537f] = 50; put(own, injEdits(own, off, 256, true));
        bad(rd(own, 0x537e, 2) === (50 * 256 + 100) / 2 && w0(own) === Math.round(first / 2), "a cranking word edited by hand is scaled too");
        // the row table of 2D1D: factor at the start of a heavy load against the interpreter
        for (const hi of [0, 1]) for (const row of [0, 5, 13, 18]) for (const ve of [140, 155, 176, 186, 200]) if (f.var5 && rows) {
          const m = altStart(); Object.assign(m, {0x11c: 0x30, 0x130: 0x40, 0x11d: hi ? 2 : 0, 0x11f: 0x20, 0x1dc: 1, 0x17b: 64, 0x199: 128, 0x2b4: 0, 0xee: row, 0xef: row, 0xca: 65535, 0xcc: 65535});
          const got = okiSlice(off, m, 0x2d0b, 0x2db5, 0x100, -1, null, {a: ve, usp: 0x280}).a, k = fuelRowK(f, off, hi, row);
          if (off[(hi ? 0x6923 : 0x6937) + row] < 255) bad(Math.abs(got - Math.max(64, Math.min(88, Math.floor(ve * k / 256)))) <= 1, `row table ${[hi, row, ve]}: ${got}, byte ${k}`);
        }
        return {name: S.name, points, tpsAlone: f.tpsAlone, rows, stock: [pulse(off, 2000, 0), pulse(off, 2000, 26)],
          half: (() => { const z = off.slice(); put(z, injEdits(z, off, 256, false)); return [pulse(z, 2000, 0), pulse(z, 2000, 26)]; })()};
      });
      if (!r) continue;
      p13++; checks += 19;
      eq(r.stock.map(x => Math.abs(x - 2000) <= 1 || Math.abs(x - 2000 * 538 / 512) <= 2), [true, true], name + " stock pulse " + r.stock);
      ok(Math.abs(r.half[0] - 1000) <= 1 && r.half[1] === r.half[0], name + " half pulse, RP7/RP8 trim (0x184) out of use " + r.half);
      ok(r.tpsAlone === !/P14-g50|Ab0VE|FAST-TRACK|P13-G00/.test(name), name + " throttle rule " + r.tpsAlone);
    }
    ok(p13 >= 14, "P13 family images: " + p13);

    // ---- panes in the editor
    await load("P13.bin");
    const cur = a => p.evaluate(a => S.cur[a], a);
    await open("FUELX"); await p.check("#fuelxOn");
    eq([await cur(0x2D0D), await cur(0x2CEB), await cur(0x6921)], [0, 0x40, 255], "extended range on");
    await open("60AA"); ok(/65…255/.test(await p.locator("#fuelNote").innerText()), "the note shows the new range");
    ok(await p.evaluate(() => document.querySelectorAll("#gridTable td.chg").length) <= 10, "recalculated cells are not marked as changed");
    await open("FUELX"); await p.uncheck("#fuelxOn");
    eq(await p.evaluate(() => S.cur.every((v, i) => v === S.orig[i])), true, "off: the file as it was");
    await p.check("#fuelxOn"); await p.evaluate(() => applyEdits([{a: 0x60AA + 60, w: 1, v: 140}], "test"));
    let asked = ""; p.once("dialog", d => { asked = d.message(); d.dismiss(); });
    await p.locator("#fuelxOn").click(); ok(/больше 96/.test(asked) && await cur(0x2D0D) === 0, "cells that would lose fuel: asks, «no» keeps the range");
    await p.evaluate(() => { while (S.undo.length) undo(); });
    if (fs.existsSync(path.join(romDir, "P14-g50.bin"))) { await load("P14-g50.bin"); await open("FUELX"); ok(await p.locator("#fuelxOn").isDisabled() && await p.locator("#fuelxRows").count() === 1, "P14-g50: not offered"); await load("P13.bin"); }
    await open("INJ"); await p.fill("#injNew", "690"); await p.click("#injSet");
    eq(await p.evaluate(() => injFactor(S.cur)), 256, "345 → 690 cc");
    await p.fill("#injNew", "2000"); await p.click("#injSet"); eq(await p.evaluate(() => injFactor(S.cur)), 256, "too large: refused");
    await p.click("#injBack"); eq(await p.evaluate(() => S.cur.every((v, i) => v === S.orig[i])), true, "factory code back");

    // ---- «Reset this table»: the maps and the cranking pulses come back together with the code
    const same = () => p.evaluate(() => S.cur.every((v, i) => v === S.orig[i])), resetBtn = () => p.getByRole("button", {name: "Сбросить эту таблицу"}).click();
    await open("FUELX"); await p.check("#fuelxOn"); await resetBtn(); ok(await same(), "reset of the extended range");
    await open("INJ"); await p.fill("#injNew", "690"); await p.click("#injSet"); await resetBtn(); ok(await same(), "reset of the injectors");
    await open("INJ"); await p.fill("#injNew", "690"); await p.click("#injSet"); await p.evaluate(() => applyEdits([{a: 0x537B, w: 2, v: 5000}], "own")); await open("537A"); await resetBtn();
    eq(await p.evaluate(() => [rd(S.cur, 0x537B, 2), rd(S.orig, 0x537B, 2)]).then(x => x[0] === Math.round(x[1] / 2)), true, "cranking table alone: stock pulses in the scale of the new injectors");
    await p.evaluate(() => { while (S.undo.length) undo(); });
    await open("INJ"); await p.uncheck("#injCrank"); await p.fill("#injNew", "600"); await p.click("#injSet"); await p.click("#injBack"); ok(await same(), "injectors without cranking pulses: factory code back");
    await p.evaluate(() => { while (S.undo.length) undo(); applyEdits(fuelxEdits(S.cur, S.orig, true), "on"); });
    eq(await p.evaluate(() => { const t = resetEdits(CATALOG.find(t => t.id === "KNOCK")); return [t.list.some(e => e.a === 0x6921), !!t.left]; }), [false, true], "the knock page leaves the limit of the extended range alone");
    eq(await p.evaluate(() => { const r = resetEdits({a: 0x60A0, n: 256, id: "hex"}).list.find(e => e.a === 0x60AA + 59); return [r.v, S.cur[0x60AA + 59]]; }).then(x => x[0] === x[1]), true, "byte view: cells come back in the scale of the open image");
    eq(await p.evaluate(() => [diffCount(S.cur, S.orig, CATALOG.find(t => t.id === "60AA")), diffCount(S.cur, S.orig, CATALOG.find(t => t.id === "FUELX"))]), [0, 3], "recalculated maps are not counted as edited");
    await p.evaluate(() => { applyEdits([{a: 0x6921, w: 1, v: 88}], "cap"); }); await open("FUELX");
    ok(await p.locator("#fuelxCap").count() === 1 && /88 и выше — ×1\.38/.test(await p.locator("#fuelxState").innerText()), "a lowered limit is shown");
    await p.evaluate(() => { while (S.undo.length) undo(); });

    // ---- autotune while the maps wait for the ignition; Ostrich: one answer allows one write
    eq(await p.evaluate(async () => {
      const dev = new Uint8Array(LIVE.target(S.cur, true)), wr = [], ost = {write: async (a, b) => { wr.push(a); }};
      const s = new LIVE.Session(ost, CATALOG_P13); s.kind = "ostrich"; s.dev = dev; const keep = {...LV}, conf = window.confirm; let asked = 0, answer = false;
      window.confirm = () => { asked++; return answer; };
      Object.assign(LV, {sess: s, state: "live", curRef: S.cur, held: 0, codeOk: false, codeAsked: false, flushing: false}); const out = [];
      const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(r => setTimeout(r, 2)); };
      applyEdits(fuelxEdits(S.cur, S.orig, true), "on"); await settle(); out.push(asked, LV.held > 400, tuneHeld(), wr.length);
      renderLiveBar(); document.querySelector("[data-lv=flush]").click(); await settle(); out.push(LV.held, tuneHeld(), s.dev[0x2D0D], LV.codeOk);
      const n = wr.length; answer = false; applyEdits(fuelxEdits(S.cur, S.orig, false), "off"); await settle(); out.push(asked, wr.length === n, s.dev[0x2D0D]);
      window.confirm = conf; Object.assign(LV, keep); renderLiveBar(); while (S.undo.length) undo(); return out;
    }), [1, true, true, 0, 0, false, 0, false, 2, true, 0], "Ostrich: held, the button writes, the next change asks again");

    // ---- byte panels: a valid edit, a refused one
    const panel0 = async (id, field, value) => { await p.fill(`#${id}-${field}`, String(value)); await p.click("#pane form button[type=submit]"); }, panel = async (...a) => { await open(a[0]); await panel0(...a); };
    await panel("IDLE", "1474", 2206); ok(await p.evaluate(() => rd(S.cur, 0x1474, 2) === rd(S.orig, 0x1474, 2)), "850 rpm above the speed with load (790): refused");
    await open("IDLE"); await p.fill("#IDLE-1487", "2083"); await panel0("IDLE", "1474", 2206);
    eq(await p.evaluate(() => [rd(S.cur, 0x1474, 2), rd(S.cur, 0x1487, 2)]), [2206, 2083], "850 and 900 rpm");
    ok(/850 об/.test(await p.locator("#pane form").innerText()), "rpm shown next to the period");
    await p.evaluate(() => { while (S.undo.length) undo(); });
    await panel("IDLE", "1487", 5000); ok(await p.evaluate(() => rd(S.cur, 0x1487, 2)) === await p.evaluate(() => rd(S.orig, 0x1487, 2)), "375 rpm refused");
    await panel("VTCON", "3595", 0); eq(await cur(0x3595), await p.evaluate(() => S.orig[0x3595]), "engage below hold refused");
    await open("VTCON"); await p.fill("#VTCON-3590", "0"); await p.fill("#VTCON-3595", "0"); await p.click("#pane form button[type=submit]"); eq([await cur(0x3590), await cur(0x3595)], [0, 0], "no speed condition");
    await panel("MAPLIM", "1F62", 250); eq(await cur(0x1F62), 250); ok(/174/.test(await p.locator("#pane form").innerText()), "limit in kPa");
    await p.evaluate(() => { while (S.undo.length) undo(); });

    // ---- refused edits, whatever way they come
    const edit = (a, w, v) => p.evaluate(([a, w, v]) => applyEdits([{a, w, v}], "test"), [a, w, v]);
    eq([await edit(0x6050, 1, 5), await edit(0x6059, 1, 250), await edit(0x6053, 1, 10), await edit(0x6053, 1, 100)], [false, false, false, true], "load axis: ends and order");
    eq([await edit(0x532F, 2, 0), await edit(0x532F, 2, 300), await edit(0x532F, 2, 256), await edit(0x532F, 2, 1)], [false, false, true, true], "throttle closing multiplier 1…256");
    await p.evaluate(() => { while (S.undo.length) undo(); });
    eq(await p.evaluate(() => [rpmToB(7900), rpmToB(10000), rpmToB(10100), rpmShown(255), rpmShown(254)]), [254, 254, 255, 10027, 7875], "RPM byte: 254 up to 10 026 rpm");

    // ---- board jumpers
    eq(await p.evaluate(() => [rpVariant(S.cur, 0, 0xFF).v, rpVariant(S.cur, 0, 0xC0).v, rpVariant(S.cur, 0x80, 0x80).v, rpStep(0x40)]), [5, 6, null, 1], "P13.bin: N00 board → variant 5, unknown coding → reset");

    // ---- files saved by other programs
    eq(await p.evaluate(() => foreignCode(S.orig).length), 0, "stock file: nothing foreign");
    ok(await p.evaluate(() => { const b = S.orig.slice(); b[0x7FBD] = 0x12; b[0x20] = 0; b[0x3951] = 0xCB; return foreignCode(b).length; }) === 3, "CROME area, serial vector, watchdog patch");
    eq(errors, [], "no page errors");
  } finally { await browser.close(); }

  // ---- Live: linked bytes (no browser)
  const E = loadEditor(), L = E.LIVE, rom = new Uint8Array(fs.readFileSync(path.join(romDir, "P13.bin")));
  const base = L.target(rom, true), s = new L.Session({}, E.CATALOG); s.kind = "ostrich"; s.dev = new Uint8Array(base);
  const plan = img => { const r = s.plan(img, true); return {data: r.data.length, code: r.code}; };
  const put = (img, list) => { for (const e of list) { img[e.a] = e.v & 255; if (e.w === 2) img[e.a + 1] = e.v >> 8; } return img; };
  const cell = new Uint8Array(rom); cell[0x60AA + 50]++;
  eq([plan(cell).data, plan(cell).code.length], [1, 0], "one cell goes at once");
  const wide = put(new Uint8Array(rom), E.fuelxEdits(rom, rom, true)); wide[0x63F8]++;
  const w = plan(wide);
  ok(w.data === 1 && w.code.includes(0x2D0D) && w.code.includes(0x6921) && w.code.filter(a => a >= 0x60AA && a < 0x623A).length > 350, "halved maps wait with the code, the ignition map does not");
  s.dev = new Uint8Array(L.target(wide, true)); const next = new Uint8Array(wide); next[0x60AA + 50]++;
  eq([plan(next).data, plan(next).code.length], [1, 0], "once the code is in the device, cells go at once again");
  s.dev = new Uint8Array(base);
  const inj = plan(put(new Uint8Array(rom), E.injEdits(rom, rom, 256, true)));
  ok(inj.data === 0 && inj.code.includes(0x537B) && inj.code.includes(0x48FB), "cranking pulses wait with the injector code");
  console.log(`PASS fuel-range: ${checks} checks`);
})().catch(e => { console.error(e); process.exit(1); });
