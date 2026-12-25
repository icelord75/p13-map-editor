// Run with node tests/p0l-tune.cjs /path/to/ROM [G50|G10]. Quick settings moved to P0L with their own places in the code: speed limiter,
// EGR, TPS transient, O2 regulator. Each panel changes only its bytes and undoes the change; the limiter block and the EGR flag are
// executed on the edited image; the 11-row EGR maps start at the row the code uses (ROM byte 0x681C = 3).
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const romDir = process.argv[2] || path.resolve(__dirname, "../../ROM"), only = process.argv[3];
const B = {
  G50: {file: "P0L-G00.bin", v4: 0x7E37, rpm: 0x2BE3, lim: 0x2BEB, cut: [0x2BDF, 0x2C00, 0x2C06], tps: 0x2745, decay: 0x2792, trimLo: 0x4375, trimHi: 0x436E, k: 0x4300},
  G10: {file: "P0L-G10.bin", v4: 0x7B9F, rpm: 0x2C6B, lim: 0x2C73, cut: [0x2C67, 0x2C88, 0x2C8E], tps: 0x27CD, decay: 0x281A, trimLo: 0x455B, trimHi: 0x4554, k: 0x44E6}};

async function check(browser, build) {
  const X = B[build], page = await browser.newPage(), errors = [];
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(pathToFileURL(path.join(__dirname, "../index.html")).href);
  const stock = fs.readFileSync(path.join(romDir, "related-code", X.file));
  await page.setInputFiles("#fileIn", {name: "p0l.bin", mimeType: "application/octet-stream", buffer: stock});
  await page.waitForFunction(() => S.name === "p0l.bin");
  const select = id => page.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id);
  const diff = () => page.evaluate(() => Object.fromEntries(Array.from(S.cur, (v, i) => [i, v]).filter(([i, v]) => v !== S.orig[i])));
  const pane = page.locator("#pane");

  // ---- speed limiter: three bytes, off = the opened file
  await select("VMAX");
  assert.equal(await page.locator("#p0lSpdState").innerText(), "Выключен.");
  await page.fill("#p0lSpdLim", "160");
  await page.click("#p0lSpdSet");
  assert.deepEqual(await diff(), {[X.rpm]: 200, [X.lim]: 160, [X.v4]: 0x99}, build + ": limiter on");
  assert.match(await page.locator("#p0lSpdState").innerText(), /отсечка от 160 км\/ч/);
  // the block itself: the cut timer 0x1EE is loaded only above both thresholds; 0x1ED is the delay, 0 = expired
  const cut = await page.evaluate(([start, end, exit]) => {
    const run = (b, rpm, vss, v4) => { const m = new Uint8Array(0x480); m[0x111] = rpm; m[0xab] = vss; m[0x124] = v4; m[0x121] = 0x20;
      okiSlice(b, m, start, end, 0x100, exit); return [m[0x1ed], m[0x1ee]].join(); };
    const v = S.cur[p0lVariant4(S.cur)[0]], out = {};
    for (const [rpm, vss] of [[201, 160], [201, 159], [200, 200], [255, 255]]) out[rpm + "/" + vss] = [run(S.cur, rpm, vss, v), run(S.orig, rpm, vss, 0x89), run(S.orig, rpm, vss, 0x99)];
    return out;
  }, X.cut);
  assert.deepEqual(cut["201/160"].slice(0, 1), ["0,3"], build + ": cut above the limit");
  assert.deepEqual([cut["201/159"][0], cut["200/200"][0]], ["5,0", "5,0"], build + ": no cut below the limit or the rpm threshold");
  for (const k in cut) assert(!cut[k][1].endsWith(",3") && !cut[k][2].endsWith(",3"), build + ": the stock threshold FF never cuts, " + k);

  // the whole code with the engine: threshold byte 10, limit 60 km/h, speed forced from 1.5 s. The delay counts down, the hold is set,
  // injection stops and the rpm byte falls; at 59 km/h nothing happens.
  await page.fill("#p0lSpdLim", "60"); await page.fill("#p0lSpdRpm", "10"); await page.click("#p0lSpdSet");
  await page.evaluate(() => { const start = resetCrankEngine;   // access to the processor model of a run
    window.probe = {st: null};
    resetCrankEngine = (b, e) => start(b, {...e, attach: st => { if (e.attach) e.attach(st); probe.st = st; }});
    window.runImage = () => { const b = S.cur.slice(); b[0x3a] = (b[0x3a] - sum(b) + 256) & 255; probe.st = null; return b; }; });
  const drive = kmh => page.evaluate(kmh => {
    const log = [], from = 1.5e6, r = resetDriveEngine(runImage(), {edges: 330, codeRead: (a, s) => { if (s.steps >= from) s.m[0xab] = kmh; },
      driveInput: step => { if (probe.st && step >= from) log.push([step, probe.st.m[0x1ed], probe.st.m[0x1ee], probe.st.m[0x111]]);
        return {gear: "N", gas: .05, brake: 0, clutch: 1}; }});
    return {log, injections: r.crank.outputs.filter(e => e.kind === "injectEnd" && e.step > 2e6 && e.step < 2.2e6).length};
  }, kmh);
  const above = await drive(100), below = await drive(59), at = (r, step) => r.log.find(x => x[0] === step);
  assert(at(above, 1.5e6)[1] > at(above, 1.7e6)[1] && at(above, 1.7e6)[1] > 0 && at(above, 1.9e6)[1] === 0, build + ": the delay counts down " + JSON.stringify(above.log.slice(0, 10)));
  assert(at(above, 1.8e6)[2] === 0 && at(above, 1.9e6)[2] === 3, build + ": the cut starts after the delay");
  assert(above.injections <= 1 && below.injections >= 4, build + ": injections " + above.injections + " / " + below.injections);
  assert(at(above, 2.15e6)[3] < 20 && at(below, 2.15e6)[3] > 30, build + ": rpm falls only above the limit");
  assert(below.log.every(x => x[2] === 0), build + ": no cut at 59 km/h");
  await page.fill("#p0lSpdLim", "160"); await page.fill("#p0lSpdRpm", "200"); await page.click("#p0lSpdSet");
  assert.deepEqual(await diff(), {[X.rpm]: 200, [X.lim]: 160, [X.v4]: 0x99});

  // ---- EGR shares the variant byte
  await select("EGR");
  assert.equal(await page.locator("#p0lEgrState").innerText(), "EGR работает.");
  await page.uncheck("#p0lEgrOn");
  assert.deepEqual(await diff(), {[X.rpm]: 200, [X.lim]: 160, [X.v4]: 0x98}, build + ": EGR off, limiter stays");
  await select("VMAX");
  await page.uncheck("#p0lSpdOn");
  assert.deepEqual(await diff(), {[X.lim]: 160, [X.v4]: 0x88}, build + ": limiter off by the rpm threshold, EGR stays off");
  const run = await page.evaluate(() => { const b = S.cur.slice(); b[0x3a] = (b[0x3a] - sum(b) + 256) & 255; const r = p0lEngineRun(b, {edges: 200});
    return [r.reset, r.now, r.pcm.m[0x224], r.pcm.m[0x124], r.pcm.crank.stopped ?? false]; });
  assert.deepEqual(run, [0x63, 0, 0x88, 0x88, false], build + ": the code sees the flag, engine runs, no codes");
  // Part load with a warm engine. ADCR7H (0x6F) = lift sensor, 0x2BC = target lift, 0x1F.4 = solenoid, 0x331.3 = stored code 12.
  // Stock: the target and the solenoid appear, an open sensor stores code 12. EGR off: none of them, also with the open sensor.
  const egr = (stock, edges, open) => page.evaluate(([stock, edges, open]) => {
    let now = 0; const o = {target: 0, valve: false, code12: false}, b = stock ? S.orig.slice() : runImage(); probe.st = null;
    const r = resetDriveEngine(b, {edges, tamper: c => { c.mux[0] = Math.floor(now / 4e5) & 1 ? 45 : 6; if (now > 1.5e6) { c.map = (150 + 48) << 7; c.mapByte = 150; } },
      driveInput: step => { now = step; const m = probe.st?.m;
        if (m) { const on = !!(m[0x1f] & 16); m[0x6f] = step > open ? 255 : 0x3d + (on ? m[0x2bc] : 0);
          o.target = Math.max(o.target, m[0x2bc]); o.valve ||= on; o.code12 ||= !!(m[0x331] & 8); }
        return {gear: "N", gas: step < 1.5e6 ? 0 : m && m[0x111] > 146 ? .04 : .16, brake: 0, clutch: 1}; }});
    return {...o, target: o.target > 0, codes: r.crank.rom.codes >>> 0, seconds: now / 1e6};
  }, [stock, edges, open]);
  const healthy = await egr(true, 3000, 1e9), broken = await egr(true, 1300, 1e6), off = await egr(false, 2200, 1e6);
  assert(healthy.target && healthy.valve && !healthy.code12, build + ": stock opens the valve " + JSON.stringify(healthy));
  assert(broken.code12 && broken.codes === 0x800, build + ": stock stores code 12 with an open sensor " + JSON.stringify(broken));
  assert(off.seconds > healthy.seconds && !off.target && !off.valve && !off.code12 && off.codes === 0, build + ": EGR off " + JSON.stringify(off));
  await select("EGR");
  await page.check("#p0lEgrOn");
  assert.deepEqual(await diff(), {[X.lim]: 160}, build + ": EGR on again");
  await page.evaluate(() => { S.cur.set(S.orig); refresh(); });

  // each of the two settings marks and resets only its own bit
  const marks = () => page.evaluate(() => ["VMAX", "EGR"].map(id => diffCount(S.orig, S.cur, CATALOG.find(t => t.id === id))));
  const reset = () => page.getByText("Сбросить эту таблицу", {exact: true}).click();
  await select("VMAX"); await page.fill("#p0lSpdLim", "160"); await page.click("#p0lSpdSet");
  assert.deepEqual(await marks(), [3, 0], build + ": the limiter does not mark EGR");
  await select("EGR"); await page.uncheck("#p0lEgrOn");
  assert.deepEqual(await marks(), [3, 1]);
  await reset();
  assert.deepEqual(await diff(), {[X.rpm]: 200, [X.lim]: 160, [X.v4]: 0x99}, build + ": EGR reset keeps the limiter");
  await page.uncheck("#p0lEgrOn"); await select("VMAX"); await reset();
  assert.deepEqual(await diff(), {[X.v4]: 0x88}, build + ": limiter reset keeps EGR off");
  await page.evaluate(() => { S.cur.set(S.orig); refresh(); });
  // variant 5 forced by the flags at the end of the ROM: the same mark and reset work on its byte
  const forced = Buffer.from(stock); forced[0x7ff1] = 0; forced[0x7ff2] = 5;
  await page.setInputFiles("#fileIn", {name: "forced.bin", mimeType: "application/octet-stream", buffer: forced});
  await page.waitForFunction(() => S.name === "forced.bin");
  const v5 = await page.evaluate(() => p0lVariant4(S.cur));
  assert.equal(v5.length, 1); assert.notEqual(v5[0], X.v4);
  await select("EGR"); await page.locator("#p0lEgrOn").setChecked(!(forced[v5[0]] & 1));
  assert.deepEqual(await diff(), {[v5[0]]: forced[v5[0]] ^ 1}); assert.deepEqual(await marks(), [0, 1], build + ": variant 5 is marked");
  await reset(); assert.deepEqual(await diff(), {}, build + ": variant 5 is reset");
  await page.setInputFiles("#fileIn", {name: "p0l.bin", mimeType: "application/octet-stream", buffer: stock});
  await page.waitForFunction(() => S.name === "p0l.bin");

  // ---- TPS transient
  await select("TRANSIENT");
  let text = await pane.innerText();
  assert(text.includes("0x15E") && text.includes("0xCC") && text.includes("5979") && !/0x146|0x532E/.test(text), build + ": P0L names in the labels");
  assert.equal(await pane.locator("form input").count(), 11);
  const input = a => pane.locator('input[id$="-' + a.toString(16).toUpperCase().padStart(4, "0") + '"]');
  await input(X.tps).fill("144"); await input(X.decay).fill(String(0x1234));
  await pane.locator("button[type=submit]").first().click();
  assert.deepEqual(await diff(), {[X.tps]: 144, [X.decay]: 0x34, [X.decay + 1]: 0x12}, build + ": transient bytes");
  await page.evaluate(() => { S.cur.set(S.orig); refresh(); });

  // ---- O2 regulator
  await select("O2");
  text = await pane.innerText();
  assert(text.includes("< 13 км/ч") && text.includes("до 13 км/ч") && !/15 км\/ч/.test(text) && !text.includes("Пороги JDM"), build + ": O2 labels");
  assert.equal(await pane.locator("form input").count(), 45);
  await input(X.trimLo).fill("50000");
  await pane.locator("button[type=submit]").first().click();
  assert((await pane.innerText()).includes("0x" + X.trimLo.toString(16).toUpperCase() + " должно быть меньше 0x" + X.trimHi.toString(16).toUpperCase()));
  assert.deepEqual(await diff(), {}, build + ": wrong limits are refused");
  await input(X.trimLo).fill("24600"); await input(0x5872).fill("50"); await input(0x5881).fill("7"); await input(X.k).fill("2561"); await input(0x5896).fill("45");
  await pane.locator("button[type=submit]").first().click();
  assert.deepEqual(await diff(), {[X.trimLo]: 24600 & 255, [X.trimLo + 1]: 24600 >> 8, 0x5872: 50, 0x5881: 7, [X.k]: 1, 0x5896: 45}, build + ": O2 bytes");
  await page.evaluate(() => { S.cur.set(S.orig); refresh(); });
  // changed code before an operand locks the panel
  await page.evaluate(a => { S.cur[a - 1] ^= 1; }, X.k); await select("O2");
  assert.equal(await pane.locator("form input").count(), 0, build + ": unknown regulator code");
  await page.evaluate(() => { S.cur.set(S.orig); refresh(); });

  // ---- first row of the EGR maps
  const rows = await page.evaluate(() => CATALOG.filter(t => t.f === "grid11").map(t => [t.id, layout(t).rowOff, S.cur[0x681C], /4…13|(Строка|Row) 14/.test(t.d)]));
  assert(rows.length >= 6 && rows.every(r => r[1] === 3 && r[2] === 3 && !r[3]), build + ": " + JSON.stringify(rows));
  assert.equal(await page.evaluate(() => CATALOG.filter(t => t.f === "grid11" && t.t.includes("3–13")).length), 4, build + ": titles of the EGR fuel and spark maps");
  await select("64C0");
  const label = await page.locator("#pane table tbody tr th").first().innerText(), word = stock.readUInt16LE(0x6006);
  assert.equal(+label.replace(/\D/g, ""), await page.evaluate(w => Math.round(per2rpm(w)), word), build + ": rpm of the first EGR row, shown " + label);
  assert.deepEqual(errors, []);
  console.log("PASS p0l-tune " + build);
  await page.close();
}
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try { for (const b of Object.keys(B)) if (!only || only === b) await check(browser, b); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
