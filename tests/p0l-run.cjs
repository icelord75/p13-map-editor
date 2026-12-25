// Run with: node tests/p0l-run.cjs [romDir] [G50|G10]   (default ../ROM, both builds; about a minute each: long runs on the OKI interpreter)
// P0L-G50 and G10 (Accord F20) on the editor's OKI M66911 interpreter: the P0L code itself runs, not only a byte comparison.
//  - reset, self-tests, the main loop and the 10 ms tasks run without an engine; the bench engine starts and idles, no codes;
//  - an image with other start-up or timer code is refused;
//  - MBOX: every pass of the main loop reads 0x6A00+i and then 0x6B00+value, value = RAM byte of item i, all 19 items come
//    round; idle, codes and advance as without the patch; the stock code does not write the RAM the patch uses;
//  - CCL: a stored code survives warm starts without the patch; with it the code goes at the power-on after N cycles without
//    rotation; a cycle with the engine running resets the count; the learned values stay.
"use strict";
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), assert = require("node:assert/strict");
const {grab} = require("../tools/editor-defs.cjs");
const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b));
const helper = name => { const i = html.indexOf("function " + name + "("), e = html.indexOf("\n", i);
  return html.slice(i, html[e - 1] === "}" ? e + 1 : html.indexOf("\n}\n", i) + 3); };
const ctx = vm.createContext({_t: s => s, HOOK: {}});
vm.runInContext("var VBAT_DIV=" + /const VBAT_DIV=([0-9.]+);/.exec(html)[1] + ";\n" +
  ["ectRaw", "mapRawKpa", "kpaMapRaw", "benchAir"].map(helper).join("") + cut("const transmissions=", "function carStep(") +
  ["P0L_MBOX_BODY", "P0L_MBOX", "P0L_CCL"].map(n => grab(html, n)).join("\n") + "\n" +
  cut("function resetInputCodes(", "function setupResetLab(") + `
var __crank = resetCrankEngine;
resetCrankEngine = function (b, e) {
  return __crank(b, {...e, codeRead: HOOK.codeRead || null,
    attach: st => { if (e.attach) e.attach(st); if (HOOK.attach) HOOK.attach(st); }});
};`, ctx);
const {resetLab, resetInputCodes, resetDriveEngine, P0L_MBOX, P0L_CCL} =
  vm.runInContext("({resetLab, resetInputCodes, resetDriveEngine, P0L_MBOX, P0L_CCL})", ctx);
const HOOK = ctx.HOOK, neutral = {gear: "N", gas: 0, brake: 0, clutch: 1};
const mean = v => v.reduce((s, x) => s + x, 0) / v.length;
const fixSum = c => { c[0x3a] = (c[0x3a] - c.reduce((s, x) => (s + x) & 255, 0) + 256) & 255; return c; };
const withBytes = (b, parts) => { const c = new Uint8Array(b); for (const [a, v] of parts) c.set(v, a); return fixSum(c); };
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; }, eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

for (const [build, file] of [["G50", "P0L-G00.bin"], ["G10", "P0L-G10.bin"]].filter(x => !process.argv[3] || x[0] === process.argv[3])) {
  const b = new Uint8Array(fs.readFileSync(path.join(romDir, "related-code", file)));
  // One ignition cycle without an engine: `ticks` periods of 10 ms.
  const cycle = (img, {ticks = 40, retained = null, ect = null} = {}) => {
    const adc = resetInputCodes(img); if (ect !== null) adc[10] = ect;
    return resetLab(img, adc, {irq: true, status: 5}, "normal", true, [0xc2, 0x30], "none", 20, true, true, ticks, null, 1, retained);
  };
  const hex = (m, a, n) => Buffer.from(m.subarray(a, a + n)).toString("hex");

  // ---- start-up
  const still = cycle(b);
  eq(still.m[0xfa], 0x63, build + ": reset code after a normal start");
  for (const task of [10, 200]) ok(still.t3Cycle.tasks.some(t => t.task === task), build + ": task " + task + " runs");
  { const broken = new Uint8Array(b); broken[0x750] ^= 1;
    assert.throws(() => cycle(broken), /проверенного P0L/, build + ": changed start-up code is refused"); checks++; }

  // ---- bench engine, stock and with the mailbox
  const EDGES = 2000;
  let st = null, armed = false;
  HOOK.codeRead = null; HOOK.attach = s => { st = s; };
  const stock = resetDriveEngine(b, {edges: EDGES, driveInput: step => {
    if (!armed && st && step >= 300000) { for (let a = 0x1cd; a <= 0x1cf; a++) st.m[a] = 0xa5; armed = true; }
    return neutral;
  }});
  ok(armed && !stock.crank.stopped, build + ": stock engine run");
  eq(hex(stock.m, 0x1cd, 3), "a5a5a5", build + ": stock code does not write the mailbox RAM");
  eq(stock.crank.rom.codes, 0, build + ": no codes");

  const M = P0L_MBOX(build);
  eq(hex(b, M.site.a, 3), Buffer.from(M.site.on).toString("hex"), build + ": mailbox site is stock");
  const mbImg = withBytes(b, [[M.site.a, M.site.off], [M.code, M.body]]);
  let pend = null, before = 0, pairs = 0, wrong = 0, races = 0, orphans = 0, first = 0, last = 0;
  const seen = new Set();
  HOOK.codeRead = (ad, s) => {
    if (ad >= M.idxWin && ad < M.idxWin + 0x20) {
      if (pend !== null) orphans++;
      pend = ad - M.idxWin; assert.ok(pend < M.items.length, "item number " + pend); before = s.m[M.items[pend][0]];
    } else if (ad >= M.valWin && ad < M.valWin + 0x100) {
      if (pend === null) { orphans++; return; }
      const v = ad - M.valWin;
      if (v !== s.m[M.items[pend][0]]) { if (v === before) races++; else wrong++; }
      seen.add(pend); pairs++; pend = null; first ||= s.steps; last = s.steps;
    }
  };
  const mb = resetDriveEngine(mbImg, {edges: EDGES, driveInput: () => neutral});
  HOOK.codeRead = null; HOOK.attach = null;
  ok(!mb.crank.stopped, build + ": mailbox engine run");
  eq([seen.size, orphans, wrong], [M.items.length, 0, 0], build + ": all items, index and value in pairs, value = RAM");
  ok(races <= pairs / 200, build + ": races " + races);
  const idle = r => mean(r.crank.torqueFrames.filter(f => f.rom && f.started).slice(-20).map(f => f.after));
  ok(Math.abs(idle(stock) - idle(mb)) <= 15, `${build}: idle ${idle(stock)} / ${idle(mb)}`);
  eq(mb.crank.rom.codes, 0, build + ": mailbox, no codes");
  ok(Math.abs(stock.crank.rom.advance - mb.crank.rom.advance) <= 2, build + ": advance");
  console.log(`${build}: idle ${idle(stock).toFixed(0)} rpm; MBOX ${pairs} pairs, a full set every ` +
    `${(M.items.length * (last - first) / pairs / 1000).toFixed(0)} ms of model time, idle ${idle(mb).toFixed(0)} rpm`);

  // ---- code clear after N ignition cycles
  const C = P0L_CCL(build), N = 3;
  for (const s of C.sites) eq(hex(b, s.a, s.on.length), Buffer.from(s.on).toString("hex"), build + ": CCL site is stock");
  const body = C.body.slice(); body[C.nIdx] = N;
  const cclImg = withBytes(b, [...C.sites.map(s => [s.a, s.off]), [C.code, body]]);
  const code6 = m => m[0x330] & 0x20, state = m => m[0x364];
  // A real code 6 (ECT out of range), stored by the firmware itself; two learned values are moved off their default 0x8000.
  const faulty = cycle(b, {ticks: 600, ect: 0}).m;
  ok(code6(faulty), build + ": code 6 is stored");
  faulty[0x304] = 0; faulty[0x305] = 0x82; faulty[0x308] = 0; faulty[0x309] = 0x83;
  const chain = (img, n, from) => { const out = []; let m = from; for (let i = 0; i < n; i++) { m = cycle(img, {retained: m}).m; out.push(m); } return out; };
  const plain = chain(b, 5, faulty);
  ok(plain.every(code6), build + ": without CCL the code survives warm starts");
  const cleared = chain(cclImg, 5, faulty);
  eq(cleared.map(m => code6(m) ? 1 : 0), [1, 1, 0, 0, 0], build + ": CCL clears at the third power-on");
  eq(cleared.map(state), [1, 2, 0, 1, 2], build + ": CCL count");
  ok(cleared.every(m => m[0xfa] === 0x63), build + ": CCL starts normally");
  // Learned values: 0x300-0x32F. 0x338-0x35D is the snapshot of the first fault (its first byte is the code number, 476C),
  // the stock routine clears it together with the codes.
  eq(hex(plain[4], 0x304, 2) + hex(plain[4], 0x308, 2), "00820083", build + ": learned values are kept on warm starts");
  // 0x312-0x315 is the time stamp of the last main-loop pass (1C1B), not a learned value.
  eq(hex(cleared[4], 0x300, 0x12), hex(plain[4], 0x300, 0x12), build + ": learned values stay after the clear");
  eq(hex(cleared[4], 0x316, 0x1a), hex(plain[4], 0x316, 0x1a), build + ": learned values stay after the clear");
  eq([plain[4][0x338], cleared[4][0x338]], [6, 0], build + ": snapshot of the first fault");
  // rotation in the second cycle (the third power-on would clear the code before the start): the count starts again
  const drive = m => resetDriveEngine(cclImg, {edges: 200, driveInput: () => neutral, retained: m});
  const run = drive(cleared[0]);
  ok(!run.crank.stopped && code6(run.m), build + ": rotation does not clear the code itself");
  eq(state(run.m) >> 7, 1, build + ": rotation mark");
  const after = chain(cclImg, 4, run.m);
  eq(after.map(state), [0, 1, 2, 0], build + ": count after a drive");
  eq(after.map(m => code6(m) ? 1 : 0), [1, 1, 1, 0], build + ": cleared only after three cycles without rotation");
  console.log(`${build}: CCL N=${N}: ${cleared.map(m => code6(m) ? "код 6" : "—").join(" ")}; после поездки ${after.map(m => code6(m) ? "код 6" : "—").join(" ")}`);
}
assert.ok(checks, "unknown build");
console.log("PASS p0l-run: " + checks + " checks");
