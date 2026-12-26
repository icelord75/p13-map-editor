// Run with: node tests/autotune.cjs [romDir]   (default ../ROM)
// Autotune of the fuel maps without a browser, on a synthetic engine with a known map error:
//  - the AFR the sensor sees follows the ECU state 2 revolutions + 150 ms earlier, with noise;
//  - steady segments in and between cells, ramps between them, a cold segment, overrun cut, a throttle stab;
//  - the log goes through LIVE.csvRow and TUNE.parseCsv, as a CSV recorded by Live;
//  - first pass: the estimated multiplier equals the error in fully covered cells (±1 %); transients are rejected;
//  - iterations with the 5 % step limit converge to the ideal map (±1.5 %, byte rounding included);
//  - only samples taken while the ECU uses the map count: enrichment mode by MAP or TPS, O2 trim at ×1.0, no knock retard;
//  - cells stay inside the working range (130…176 in stock, 64…255 with the extended range); HIGH map with VTEC; trace mismatch.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {loadEditor} = require("../tools/editor-defs.cjs");

const E = loadEditor(), L = E.LIVE, T = E.TUNE;
const romDir = process.argv.slice(2).find(a => !a.startsWith("--")) || path.join(__dirname, "..", "..", "ROM");
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

const rom = (() => {
  for (const f of ["P13.bin", ...fs.readdirSync(romDir)]) {
    const p = path.join(romDir, f);
    if (!fs.existsSync(p) || !/\.bin$/i.test(f)) continue;
    const b = new Uint8Array(fs.readFileSync(p));
    if (b.length === 0x8000 && E.SIG.every(([a, s]) => s.every((v, i) => b[a + i] === v))) return {name: f, b};
  }
  throw new Error("нужен ROM P13 в " + romDir);
})();

// The test needs cells inside the working range of the factory code with room on both sides: 150 everywhere.
// The stock bytes are used in the checks of the rule and of the range at the end.
const stock = new Uint8Array(rom.b);
rom.b.fill(150, 0x60AA, 0x623A);

// raw ECT code for a temperature (inverse of the thermistor conversion)
const ectRaw = c => { let best = 1; for (let x = 1; x < 255; x++) if (Math.abs(L.therm(x) - c) < Math.abs(L.therm(best) - c)) best = x; return best; };
const RAW_ECT = {88: ectRaw(88), 60: ectRaw(60)};

// ECU frame for a state
function frame(st) {
  const d = new Uint8Array(0x3C), per = Math.round(1875000 / st.rpm);
  d[0] = per >> 8; d[1] = per & 255;
  d[0x12] = Math.round(st.load / 2 + 24);
  d[0x14] = st.tps; d[0x10] = RAW_ECT[st.ect]; d[0x11] = 120;
  const inj = st.cut ? 0 : 750; d[0x24] = inj >> 8; d[0x25] = inj & 255;
  d[0x20] = Math.round(128 * (st.trim || 1));
  if (st.vtec) d[0x0C] |= 8;
  d[0x27] = st.retard || 0;
  return d;
}

// the engine: needed fuel = map × (1 + err) in the cells; AFR seen = target × needed / given, interpolated like the ECU does
function afrOf(st, cur, ideal, tuner) {
  const map = st.vtec ? "HIGH" : "LOW", a = T.MAPS[map].a;
  const r = T.frac(T.periodAxis(cur, map), Math.round(1875000 / st.rpm), true), c = T.frac(T.loadAxis(cur), st.load, false);
  const cells = T.cellWeights(r, c);
  let given = 0, need = 0, tgt = 0;
  for (const [i, w] of cells) { given += w * cur[a + i]; need += w * ideal[a + i]; tgt += w * tuner.targets[map][i]; }
  return tgt * need / given;
}

// centre of a cell in rpm / load; between: halfway to the next one
const cellPoint = (cur, map, r, c) => ({rpm: 1875000 / T.periodAxis(cur, map)[r], load: T.loadAxis(cur)[c]});

function drive(cur, ideal, tuner, {closedLoop = false, seed = 1} = {}) {
  let rnd = seed; const noise = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - .5);
  const segs = [];
  // steady points: cell centres of the region with the error and a few around, LOW and HIGH
  for (const [r, c] of [[5, 2], [6, 3], [7, 3], [6, 4], [8, 5], [9, 6], [10, 4], [7, 2]]) segs.push({...cellPoint(cur, "LOW", r, c), tps: 190, ect: 88, dur: 4000});
  for (const [r, c] of [[14, 7], [15, 8], [16, 8]]) segs.push({...cellPoint(cur, "HIGH", r, c), tps: 200, ect: 88, vtec: true, dur: 4000});
  segs.push({...cellPoint(cur, "LOW", 6, 3), tps: 190, ect: 60, dur: 3000, cold: true});       // cold: a rich AFR must not count
  segs.push({...cellPoint(cur, "LOW", 9, 1), tps: 30, ect: 88, dur: 2000, cut: true});         // overrun cut
  segs.push({...cellPoint(cur, "LOW", 6, 3), tps: 60, ect: 88, dur: 3000, part: true});        // part throttle: the map is not in use
  segs.push({...cellPoint(cur, "LOW", 7, 3), tps: 190, ect: 88, dur: 2000, part: true, retard: 9});   // knock retard: extra fuel factors
  const log = [], dt = 100;
  let t = 0, prev = segs[0];
  for (const sg of segs) {
    // ramp of 600 ms from the previous point: never steady long enough
    for (let k = 0; k < 6; k++, t += dt) {
      const f = k / 6, st = {rpm: prev.rpm + (sg.rpm - prev.rpm) * f, load: Math.round(prev.load + (sg.load - prev.load) * f), tps: Math.round(prev.tps + (sg.tps - prev.tps) * f) + 10 * (k === 3), ect: sg.ect, vtec: sg.vtec};
      log.push({t, st});
    }
    for (let k = 0; k < sg.dur / dt; k++, t += dt) log.push({t, st: {rpm: sg.rpm * (1 + noise() * .01), load: sg.load, tps: sg.tps, ect: sg.ect, vtec: sg.vtec, cut: sg.cut, cold: sg.cold, part: sg.part, retard: sg.retard}});
    prev = sg;
  }
  // sensor: the state 2 revolutions + 150 ms earlier
  const rows = [];
  for (const e of log) {
    const back = e.t - (120000 / e.st.rpm + 150);
    const src = [...log].reverse().find(x => x.t <= back) || log[0];
    let afr = afrOf(src.st, cur, ideal, tuner) * (1 + noise() * .006);
    if (src.st.cold) afr = 12.0;
    if (src.st.cut) afr = 22;
    if (src.st.part) afr = 12.5;
    let st = e.st;
    if (closedLoop && !st.cold && !st.cut && !st.part) {
      // the ECU trims by its narrow-band sensor: the wideband sees the target, the trim carries the map error
      st = {...st, trim: afrOf(st, cur, ideal, tuner) / tunerTarget(tuner, cur, st)};
      afr = tunerTarget(tuner, cur, src.st) * (1 + noise() * .006);
    }
    rows.push(L.csvRow(e.t, frame(st), null, afr));
  }
  return L.csvHeader() + "\n" + rows.join("\n");
}
function tunerTarget(tuner, cur, st) {
  const map = st.vtec ? "HIGH" : "LOW";
  const r = T.frac(T.periodAxis(cur, map), Math.round(1875000 / st.rpm), true), c = T.frac(T.loadAxis(cur), st.load, false);
  let s = 0, w = 0; for (const [i, k] of T.cellWeights(r, c)) { s += k * tuner.targets[map][i]; w += k; }
  return s / w;
}

// ideal map: LOW −12 % fuel needed less in rows 5–7 / cols 2–3, +8 % more in rows 8–10 / cols 4–6; HIGH +6 % in rows 14–16
function idealOf(cur) {
  const m = new Uint8Array(cur);
  const set = (map, r0, r1, c0, c1, e) => { for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const a = T.MAPS[map].a + r * 10 + c; m[a] = Math.round(cur[a] * (1 + e)); } };
  set("LOW", 5, 7, 2, 3, -0.12); set("LOW", 8, 10, 4, 6, 0.08); set("HIGH", 14, 16, 7, 8, 0.06);
  return m;
}

// --csv: print the first-pass log (CSV as written by Live) for the browser test and stop
if (process.argv.includes("--csv")) {
  const cur = new Uint8Array(rom.b), tuner = T.createTuner(cur);
  process.stdout.write(drive(cur, idealOf(cur), tuner) + "\n");
  process.exit(0);
}

// ------------------------------------------------------------------ geometry
{
  const w = T.cellWeights(3.25, 4.5);
  ok(Math.abs(w.reduce((s, x) => s + x[1], 0) - 1) < 1e-12 && w.length === 4, "4 weights summing to 1");
  ok(T.cellWeights(3, 4).length === 1, "a cell centre has one weight");
  ok(T.frac([10, 8, 6], 9, true) === 0.5 && T.frac([0, 50, 100], 75, false) === 1.5 && T.frac([0, 50, 100], 300, false) === 2, "fractional axis index");
  const tl = T.defaultTargets(rom.b, "LOW"), th = T.defaultTargets(rom.b, "HIGH");
  ok(Math.abs(tl[0] - 14.7) < 1e-6 && Math.abs(tl[9] - 12.8) < 1e-6 && Math.abs(th[9] - 12.6) < 1e-6, "default targets");
}

// ------------------------------------------------------------------ first pass, open loop
const cur0 = new Uint8Array(rom.b), ideal = idealOf(cur0);
{
  const tuner = T.createTuner(cur0);
  const rows = T.parseCsv(drive(cur0, ideal, tuner));
  T.runCsv(tuner, rows);
  const want = (map, r, c) => ideal[T.MAPS[map].a + r * 10 + c] / cur0[T.MAPS[map].a + r * 10 + c];
  for (const [map, r, c] of [["LOW", 6, 3], ["LOW", 7, 3], ["LOW", 9, 6], ["LOW", 8, 5], ["HIGH", 15, 8], ["LOW", 10, 4]]) {
    const i = r * 10 + c, w = tuner.acc[map].w[i], m = tuner.acc[map].m[i] / w;
    assert.ok(w >= 20, `${map} ${r},${c} confidence ${w}`);
    assert.ok(Math.abs(m - want(map, r, c)) < 0.01, `${map} ${r},${c}: ${m.toFixed(4)} vs ${want(map, r, c).toFixed(4)}`);
  }
  checks++;
  const rj = tuner.stats.rejected;
  ok(rj.cold > 20 && rj.cut > 10, "cold and cut rejected: " + JSON.stringify(rj));
  ok(rj.noMap > 15 && rj.retard > 10, "part throttle and knock retard rejected: " + JSON.stringify(rj));
  ok((rj.rpm || 0) + (rj.load || 0) + (rj.tps || 0) + (rj.short || 0) > 30, "ramps rejected");
  ok(tuner.acc.LOW.w[6 * 10 + 3] < 60 && Math.abs(tuner.acc.LOW.m[63] / tuner.acc.LOW.w[63] - want("LOW", 6, 3)) < 0.01, "the cold rich segment did not pull the cell");
  const sug = tuner.suggestions(cur0);
  ok(sug.every(s => Math.abs(s.new / s.old - 1) <= 0.05 + 0.5 / s.old), "step limited to 5 %");
  ok(sug.some(s => s.map === "HIGH"), "HIGH map tuned when VTEC is on");
  console.log(`first pass: ${tuner.stats.used} samples used, rejected ${JSON.stringify(rj)}, ${sug.length} cells suggested`);
}

// ------------------------------------------------------------------ iterations converge
{
  let cur = new Uint8Array(cur0), it = 0, worst = 1;
  const watch = [["LOW", 6, 3], ["LOW", 7, 3], ["LOW", 9, 6], ["LOW", 8, 5], ["LOW", 10, 4], ["HIGH", 15, 8]];
  for (; it < 6; it++) {
    const tuner = T.createTuner(cur);
    T.runCsv(tuner, T.parseCsv(drive(cur, ideal, tuner, {seed: 7 + it})));
    for (const s of tuner.suggestions(cur)) cur[s.a] = s.new;
    worst = Math.max(...watch.map(([map, r, c]) => { const a = T.MAPS[map].a + r * 10 + c; return Math.abs(cur[a] / ideal[a] - 1); }));
    if (worst < 0.015) break;
  }
  ok(worst < 0.015, `converged: worst ${(worst * 100).toFixed(2)} % after ${it + 1} iterations`);
  const untouched = Array.from({length: 200}, (_, i) => i).filter(i => ![...watch].some(([m, r, c]) => m === "LOW" && Math.abs(r * 10 + c - i) < 25));
  ok(untouched.filter(i => cur[0x60AA + i] !== cur0[0x60AA + i] && i >= 150).length === 0, "cells the drive never visited stay as they were");
  console.log(`iterations: ${it + 1}, worst watched cell ${(worst * 100).toFixed(2)} % from the ideal map`);
}

// ------------------------------------------------------------------ closed loop: the trim moves, so the map is not in use
{
  const tuner = T.createTuner(cur0);
  T.runCsv(tuner, T.parseCsv(drive(cur0, ideal, tuner, {closedLoop: true, seed: 3})));
  const i = 6 * 10 + 3;
  ok(tuner.stats.rejected.closed > 50 && tuner.acc.LOW.w[i] === 0, "samples under the O2 correction do not reach the map: " + JSON.stringify(tuner.stats.rejected));
}

// ------------------------------------------------------------------ when the ECU uses the map; working range of a cell
{
  const load = f => new Uint8Array(fs.readFileSync(path.join(romDir, f)));
  // points from runs of 2BC3–2CEA: [file, rpm, load, tps, on]
  const st = (rpm, l, tps, more = {}) => ({t: 0, rpm, period: Math.round(1875000 / rpm), load: l, tps, ect: 88, ectRaw: RAW_ECT[88], inj: 700, trim: 1, vtec: false, start: false, knock: 0, retard: 0, ...more});
  const feed = (img, s, afr = 13) => { const t = T.createTuner(img); for (let k = 0; k <= 30; k++) t.push({...s, t: k * 100}); return [t.feedAfr(3000, afr, {rom: img}), t]; };
  const on = (f, rpm, l, tps) => typeof feed(typeof f === "string" ? load(f) : f, st(rpm, l, tps))[0] === "object";
  const fi = E.fuelInfo(stock);
  ok(fi.tpsAlone && !fi.var5 && fi.one === 128 && fi.cap === 176, "P13.bin: map by MAP or TPS, cells 128…176");
  ok(on(stock, 2500, 250, 40) && on(stock, 2500, 100, 250) && !on(stock, 2500, 100, 60), "P13.bin: by MAP, by TPS, neither");
  if (fs.existsSync(path.join(romDir, "P14-g50.bin"))) {
    const g = load("P14-g50.bin"), i = E.fuelInfo(g);
    ok(i.var5 && !i.tpsAlone && on(g, 2500, 250, 40) && !on(g, 2500, 100, 250), "P14-g50 (variant bit 0x20): by MAP only");
  }
  // range: a stock cell above the limit starts from the limit, a cell at the limit gets no more
  const img = new Uint8Array(rom.b), at = cellPoint(img, "LOW", 8, 6), a = 0x60AA + 86;
  const one = (v, afr) => { img[a] = v; const [, t] = feed(img, st(at.rpm, at.load, 250), afr);
    for (let k = 0; k < 30; k++) t.feedAfr(3000, afr, {rom: img}); return t.suggestions(img).find(x => x.a === a); };
  const lean = one(176, 14.5), rich = one(200, 11.5), low = one(100, 11.5), mid = one(150, 14.5);
  ok(lean.limit === "hi" && lean.new === 176, "at the ceiling and lean: no change, marked");
  ok(rich.new <= 176 && rich.new >= 166, "a cell above the ceiling is corrected from the ceiling: " + rich.new);
  ok(low.limit === "lo" && low.new === 100, "at the floor and rich: no change, marked");
  ok(mid.new === 158 && !mid.limit, "inside the range: a normal step: " + mid.new);
  // extended range: the same lean cell can grow
  const wide = new Uint8Array(img); wide[a] = 176;
  for (const e of E.fuelxEdits(wide, img, true)) wide[e.a] = e.v;
  ok(E.fuelInfo(wide).one === 64 && E.fuelInfo(wide).cap === 255 && wide[a] === 88, "extended range: 64…255, 176 → 88");
  const [, t] = feed(wide, st(at.rpm, at.load, 250), 14.5); for (let k = 0; k < 30; k++) t.feedAfr(3000, 14.5, {rom: wide});
  ok(t.suggestions(wide).find(x => x.a === a).new === 92, "the extended range has room above 88");
  // a hot engine gets extra fuel by its own ECT table: such samples must not lean the map (table 528B starts at raw 30, about 99 °C)
  const hot = raw => feed(img, st(at.rpm, at.load, 250, {ect: 104, ectRaw: raw}))[0];
  ok(hot(26) === "hot" && typeof hot(31) === "object", "P13.bin: samples with the ECT enrichment rejected");
  // 5 minutes above the rpm byte 13CD (≈6770 rpm): the floor ×1.375 works whatever the cell says
  const long = (r0, r1, ms) => { const t = T.createTuner(img); let k = 0; for (; k < ms; k += 1000) t.push(st(r0, 250, 250, {t: k}));
    for (let j = 0; j <= 30; j++) t.push(st(r1, 250, 250, {t: k + j * 100})); return t.feedAfr(k + 3000, 13, {rom: img}); };
  ok(long(7200, 7200, 245000) === "long" && typeof long(7200, 7200, 100000) === "object" && typeof long(7200, 3000, 245000) === "object", "a long run at high rpm");
  ok(feed(img, st(at.rpm, at.load, 250))[1].feedAfr(3000, 13, {rom: img, held: true}) === "held", "maps not in the emulator yet: nothing is counted");
  // row table of the variants with bit 0x20: 119/256 instead of a half at the start of a heavy load, so cells up to 190 still work
  if (fs.existsSync(path.join(romDir, "P14-g50.bin"))) {
    const g = load("P14-g50.bin"), gi = E.fuelInfo(g), q = cellPoint(g, "LOW", 14, 8), b = 0x60AA + 148;
    ok(E.fuelRowCap(gi, g, false, 14) === 190 && E.fuelRowCap(gi, g, false, 5) === 176 && E.fuelRowCap(gi, g, true, 14) === 176, "P14-g50: ceiling of a cell by row");
    g.fill(180, 0x60AA, 0x6172);
    const [, t] = feed(g, st(q.rpm, q.load, 250), 14.5); for (let k = 0; k < 30; k++) t.feedAfr(3000, 14.5, {rom: g});
    const s = t.suggestions(g).find(x => x.a === b); ok(s && !s.limit && s.new === 189, "P14-g50: a lean cell of 180 can still grow at 5000 rpm: " + JSON.stringify([s, q, t.stats]));
  }
  // Ab0VE leaves the second MAP table empty: the rpm above 7850 keeps the threshold of the first one
  if (fs.existsSync(path.join(romDir, "Ab0VE_P13.bin"))) { const b = load("Ab0VE_P13.bin"); ok(E.fuelEntry(E.fuelInfo(b), b, 8000).map === 80, "Ab0VE: threshold 80 at 8000 rpm"); }
  // a changed fuel calculation: no guesses
  const alien = new Uint8Array(img); alien[0x2D0D] = 0x53;
  ok(feed(alien, st(at.rpm, at.load, 250))[0] === "code", "unknown fuel code rejected");
}

// ------------------------------------------------------------------ trace mismatch, no data, bad AFR
{
  const tuner = T.createTuner(cur0);
  ok(tuner.feedAfr(1000, 14.7) === "noData");
  for (let t = 0; t <= 2000; t += 100) tuner.push({t, rpm: 3000, period: 625, load: 120, tps: 190, ect: 88, ectRaw: RAW_ECT[88], inj: 700, trim: 1, vtec: false, start: false, knock: 0, retard: 0});
  ok(tuner.feedAfr(2000, 14.7, {readMap: "HIGH"}) === "trace", "the ECU reads the other map");
  ok(tuner.feedAfr(2000, null) === "afr");
  ok(typeof tuner.feedAfr(2000, 14.7) === "object", "steady state accepted");
  ok(tuner.feedAfr(2000, 40) === "range", "absurd AFR rejected");
  tuner.reset(); ok(tuner.stats.used === 0 && tuner.acc.LOW.w.every(x => x === 0));
  // delay: 100 ms after a jump from 3000 to 4000 rpm the sensor still sees the gas of the steady 3000 rpm
  for (let t = 2100; t <= 3000; t += 100) tuner.push({t, rpm: 4000, period: 469, load: 120, tps: 190, ect: 88, ectRaw: RAW_ECT[88], inj: 700, trim: 1, vtec: false, start: false, knock: 0, retard: 0});
  const res = tuner.feedAfr(2100, 14.7);
  ok(typeof res === "object" && Math.abs(res.r - T.frac(T.periodAxis(cur0, "LOW"), 625, true)) < 1e-9, "sample placed at the state 2 revolutions + 150 ms earlier");
}

// ------------------------------------------------------------------ CSV errors
// ------------------------------------------------------------------ evidence belongs to the byte it was measured with
{
  const cur = new Uint8Array(rom.b), tuner = T.createTuner(cur);
  T.runCsv(tuner, T.parseCsv(drive(cur, idealOf(cur), tuner)));
  const i = 6 * 10 + 3, a = T.MAPS.LOW.a + i, j = 7 * 10 + 3;
  assert.ok(tuner.acc.LOW.w[i] >= 20 && tuner.acc.LOW.w[j] >= 20);
  const before = tuner.suggestions(cur).find(s => s.map === "LOW" && s.i === i);
  assert.ok(before && before.new < before.old, "a suggestion for the rich cell");
  cur[a] = before.new;                                  // the user makes the correction by hand
  const after = tuner.suggestions(cur);
  assert.ok(!after.some(s => s.map === "LOW" && s.i === i), "the same correction is not offered on top of the hand edit");
  assert.equal(tuner.acc.LOW.w[i], 0); assert.ok(tuner.acc.LOW.w[j] >= 20, "other cells keep their evidence"); checks++;
  cur[a] = before.old;                                  // undo: the cell starts again, it does not get the old evidence back
  assert.ok(!tuner.suggestions(cur).some(s => s.map === "LOW" && s.i === i)); checks++;
}

assert.throws(() => T.parseCsv("a,b\n1,2"), /t_ms/); checks++;
assert.throws(() => T.parseCsv("t_ms,rpm,raw\n1,2,00"), /afr/); checks++;

console.log(`PASS autotune: ${checks} checks (${rom.name})`);
