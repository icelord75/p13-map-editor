// Run with: node tests/autotune.cjs [romDir]   (default ../ROM)
// Autotune of the fuel maps without a browser, on a synthetic engine with a known map error:
//  - the AFR the sensor sees follows the ECU state 2 revolutions + 150 ms earlier, with noise;
//  - steady segments in and between cells, ramps between them, a cold segment, overrun cut, a throttle stab;
//  - the log goes through LIVE.csvRow and TUNE.parseCsv, as a CSV recorded by Live;
//  - first pass: the estimated multiplier equals the error in fully covered cells (±1 %); transients are rejected;
//  - iterations with the 5 % step limit converge to the ideal map (±1.5 %, byte rounding included);
//  - closed loop: the measured AFR is 14.7 and the O2 trim carries the error; HIGH map with VTEC; trace mismatch.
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
  for (const [r, c] of [[5, 2], [6, 3], [7, 3], [6, 4], [8, 5], [9, 6], [10, 4], [7, 2]]) segs.push({...cellPoint(cur, "LOW", r, c), tps: 60 + c * 8, ect: 88, dur: 4000});
  for (const [r, c] of [[14, 7], [15, 8], [16, 8]]) segs.push({...cellPoint(cur, "HIGH", r, c), tps: 160, ect: 88, vtec: true, dur: 4000});
  segs.push({...cellPoint(cur, "LOW", 6, 3), tps: 70, ect: 60, dur: 3000, cold: true});        // cold: a rich AFR must not count
  segs.push({...cellPoint(cur, "LOW", 9, 1), tps: 30, ect: 88, dur: 2000, cut: true});         // overrun cut
  const log = [], dt = 100;
  let t = 0, prev = segs[0];
  for (const sg of segs) {
    // ramp of 600 ms from the previous point: never steady long enough
    for (let k = 0; k < 6; k++, t += dt) {
      const f = k / 6, st = {rpm: prev.rpm + (sg.rpm - prev.rpm) * f, load: Math.round(prev.load + (sg.load - prev.load) * f), tps: Math.round(prev.tps + (sg.tps - prev.tps) * f) + 10 * (k === 3), ect: sg.ect, vtec: sg.vtec};
      log.push({t, st});
    }
    for (let k = 0; k < sg.dur / dt; k++, t += dt) log.push({t, st: {rpm: sg.rpm * (1 + noise() * .01), load: sg.load, tps: sg.tps, ect: sg.ect, vtec: sg.vtec, cut: sg.cut, cold: sg.cold}});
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
    let st = e.st;
    if (closedLoop && !st.vtec && !st.cold && !st.cut) {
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

// ------------------------------------------------------------------ closed loop: AFR 14.7, the error is in the O2 trim
{
  const tuner = T.createTuner(cur0);
  T.runCsv(tuner, T.parseCsv(drive(cur0, ideal, tuner, {closedLoop: true, seed: 3})));
  const i = 6 * 10 + 3, m = tuner.acc.LOW.m[i] / tuner.acc.LOW.w[i], want = ideal[0x60AA + i] / cur0[0x60AA + i];
  ok(Math.abs(m - want) < 0.012, `closed loop via trim: ${m.toFixed(4)} vs ${want.toFixed(4)}`);
}

// ------------------------------------------------------------------ trace mismatch, no data, bad AFR
{
  const tuner = T.createTuner(cur0);
  ok(tuner.feedAfr(1000, 14.7) === "noData");
  for (let t = 0; t <= 2000; t += 100) tuner.push({t, rpm: 3000, period: 625, load: 120, tps: 90, ect: 88, inj: 700, trim: 1, vtec: false, start: false, knock: 0});
  ok(tuner.feedAfr(2000, 14.7, {readMap: "HIGH"}) === "trace", "the ECU reads the other map");
  ok(tuner.feedAfr(2000, null) === "afr");
  ok(typeof tuner.feedAfr(2000, 14.7) === "object", "steady state accepted");
  ok(tuner.feedAfr(2000, 40) === "range", "absurd AFR rejected");
  tuner.reset(); ok(tuner.stats.used === 0 && tuner.acc.LOW.w.every(x => x === 0));
  // delay: 100 ms after a jump from 3000 to 4000 rpm the sensor still sees the gas of the steady 3000 rpm
  for (let t = 2100; t <= 3000; t += 100) tuner.push({t, rpm: 4000, period: 469, load: 120, tps: 90, ect: 88, inj: 700, trim: 1, vtec: false, start: false, knock: 0});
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
