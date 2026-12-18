// Run with: node tests/mailbox.cjs [romDir]   (default ../ROM; a few minutes: long ROM runs on the OKI interpreter)
// The mailbox patch (patches/mailbox.asm, quick setting MBOX) on the editor's OKI M66911 interpreter:
//  - the patch bytes in the editor equal the asm662 build, if oki66k-tools is next to the project;
//  - without the patch the RAM bytes 0x1C0-0x1D7 (the patch uses 0x1C9-0x1CB) stay untouched in a long run;
//  - with the patch every pass of the background loop reads 0x5A00+i and then 0x5B00+value, and the value is the
//    RAM byte of item i at that moment; all 19 items come round; the share of interpreter time is reported;
//  - the warm idle, the codes and the advance stay as without the patch.
"use strict";
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), os = require("node:os");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {grab} = require("../tools/editor-defs.cjs");

const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const physics = html.slice(html.indexOf("const transmissions="), html.indexOf("function carStep("));
const cpuCode = html.slice(html.indexOf("function resetInputCodes("), html.indexOf("function setupResetLab("));
const helper = name => { const i = html.indexOf("function " + name + "("), e = html.indexOf("\n", i);
  return html.slice(i, html[e - 1] === "}" ? e + 1 : html.indexOf("\n}\n", i) + 3); };
const mbox = ["MBOX", "mboxState", "mboxEdits"].map(n => grab(html, n).replace(/^const\s/, "var ")).join("\n");
const ctx = vm.createContext({_t: s => s, HOOK: {}});
vm.runInContext("var VBAT_DIV=" + /const VBAT_DIV=([0-9.]+);/.exec(html)[1] + ";\n" + helper("ectRaw") + helper("mapRawKpa") + helper("kpaMapRaw") + helper("benchAir") + physics + mbox + "\n" + cpuCode + `
var __crank = resetCrankEngine;
resetCrankEngine = function (b, e) {
  return __crank(b, {...e, codeRead: HOOK.codeRead || null,
    attach: st => { if (e.attach) e.attach(st); if (HOOK.attach) HOOK.attach(st); }});
};`, ctx);
const HOOK = ctx.HOOK;
const run = (rom, opts) => vm.runInContext("resetDriveEngine", ctx)(rom, opts);
const {MBOX, mboxState, mboxEdits, isCrankReferenceRom} = vm.runInContext("({MBOX, mboxState, mboxEdits, isCrankReferenceRom})", ctx);

const sum8 = b => b.reduce((s, x) => (s + x) & 255, 0);
function patched(b) {
  const c = new Uint8Array(b);
  for (const e of mboxEdits(true)) c[e.a] = e.v;
  c[0x3a] = (c[0x3a] - sum8(c) + 256) & 255;
  return c;
}
const mean = v => v.reduce((s, x) => s + x, 0) / v.length;
let checks = 0;

// ------------------------------------------------------------------ the editor bytes are the asm662 build
{
  const asm = path.join(__dirname, "..", "..", "oki66k-tools", "src", "asm", "asm662");
  const src = path.join(__dirname, "..", "docs", "patches", "mailbox.asm");
  if (fs.existsSync(asm) && fs.existsSync(src)) {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mbox-")), "m.bin");
    execFileSync(asm, ["-m", "66911", src, out]);
    const b = fs.readFileSync(out);
    assert.deepEqual(Array.from(b.subarray(MBOX.site.a, MBOX.site.a + 3)), Array.from(MBOX.site.off));
    assert.deepEqual(Array.from(b.subarray(MBOX.code, MBOX.code + MBOX.body.length)), Array.from(MBOX.body));
    assert.ok(Array.from(b.subarray(MBOX.code + MBOX.body.length, 0x6000)).every(x => x === 0xff), "nothing else in 0x59D3-0x5FFF");
    MBOX.items.forEach(([ram], i) => { assert.equal(b[0x5980 + i] | b[0x59c0 + i] << 8, ram); });
    checks++;
    console.log("asm662 build = editor bytes (" + MBOX.body.length + " bytes at 0x5900, CAL at 0x0C7E)");
  } else console.log("oki66k-tools not found — asm662 comparison skipped");
}

// ------------------------------------------------------------------ all known ROMs: stock state, room for the patch
const roms = fs.readdirSync(romDir).filter(f => /\.bin$/i.test(f)).sort()
  .map(f => ({name: f, b: new Uint8Array(fs.readFileSync(path.join(romDir, f)))})).filter(r => r.b.length === 0x8000);
for (const r of roms) {
  assert.equal(mboxState(r.b), "off", r.name + ": stock");
  const p = patched(r.b);
  assert.equal(mboxState(p), "on", r.name + ": patched");
  assert.equal(sum8(p), 0, r.name);
  // Exercise a nonzero input checksum even when every local ROM is valid.
  const offByOne = r.b.slice();
  offByOne[0x3a] = (offByOne[0x3a] + 1 - sum8(r.b)) & 255;
  assert.equal(sum8(offByOne), 1);
  assert.equal(sum8(patched(offByOne)), 0, r.name + ": nonzero initial checksum");
}
checks++;
const refs = roms.filter(r => isCrankReferenceRom(r.b));
assert.ok(refs.length >= 3, "reference ROMs for ROM runs: " + refs.length);
for (const r of refs) assert.ok(isCrankReferenceRom(patched(r.b)), r.name + ": patched image still runs on the bench");
checks++;

// ------------------------------------------------------------------ ROM runs
const EDGES = 3000;
const neutral = {gear: "N", gas: 0, brake: 0, clutch: 1};
const pick = [refs.find(r => r.name === "P13.bin") || refs[0], ...refs.filter(r => r.name !== "P13.bin").slice(0, 2)];
for (const r of pick) {
  // 1. stock image: a sentinel in 0x1C0-0x1D7 after start-up survives the run
  let st = null, armed = false;
  HOOK.attach = s => { st = s; }; HOOK.codeRead = null;
  const stock = run(r.b, {edges: EDGES, driveInput: step => {
    if (!armed && st && step >= 300000) { for (let a = 0x1c0; a < 0x1d8; a++) st.m[a] = 0xa5; armed = true; }
    return neutral;
  }});
  assert.ok(armed && !stock.crank.stopped, r.name + ": stock run");
  for (let a = 0x1c0; a < 0x1d8; a++) assert.equal(st.m[a], 0xa5, `${r.name}: stock code wrote RAM 0x${a.toString(16)}`);
  checks++;

  // 2. patched image: pairs (index, value) in the trace windows, the value is the RAM byte of the item
  const img = patched(r.b);
  let pend = null, before = 0, races = 0, pairs = 0, wrong = 0, orphans = 0, firstStep = 0, lastStep = 0;
  const seen = new Set(), wrongList = [];
  HOOK.attach = s => { st = s; };
  HOOK.codeRead = (ad, s) => {
    if (ad >= MBOX.idxWin && ad < MBOX.idxWin + 0x20) {
      if (pend !== null) orphans++;
      pend = ad - MBOX.idxWin;
      assert.ok(pend < MBOX.items.length, "item number " + pend);
      before = s.m[MBOX.items[pend][0]];   // the routine loads the byte between the two reads
    } else if (ad >= MBOX.valWin && ad < MBOX.valWin + 0x100) {
      if (pend === null) { orphans++; return; }
      const v = ad - MBOX.valWin, want = s.m[MBOX.items[pend][0]];
      if (v !== want && v === before) races++;      // an interrupt changed the byte after the routine loaded it
      else if (v !== want) { wrong++; if (wrongList.length < 5) wrongList.push({item: pend, ram: MBOX.items[pend][0].toString(16), got: v, ram_now: want, step: s.steps}); }
      seen.add(pend); pairs++; pend = null;
      if (!firstStep) firstStep = s.steps; lastStep = s.steps;
    }
  };
  const mb = run(img, {edges: EDGES, driveInput: () => neutral});
  HOOK.codeRead = null; HOOK.attach = null;
  assert.ok(!mb.crank.stopped, r.name + ": patched run");
  assert.equal(seen.size, MBOX.items.length, r.name + ": all items");
  assert.equal(orphans, 0, r.name + ": every read 0x5A00+i is followed by its value");
  if (wrong) console.log(r.name, "mismatches", wrong, "of", pairs, JSON.stringify(wrongList));
  assert.equal(wrong, 0, r.name + ": values = RAM (at the index read or the value read)");
  assert.ok(races <= pairs / 200, r.name + ": races " + races);
  checks++;
  const seconds = (lastStep - firstStep) / 1e6, perSec = pairs / seconds;
  const share = pairs * 35 / (mb.steps || lastStep);   // 35 instructions per call (CAL … RT)

  // 3. behaviour: warm idle, codes and advance as without the patch
  const tail = run => run.crank.torqueFrames.filter(f => f.rom && f.started).slice(-20);
  const a = tail(stock), b = tail(mb);
  const ra = mean(a.map(f => f.after)), rb = mean(b.map(f => f.after));
  assert.ok(Math.abs(ra - rb) <= 15, `${r.name}: idle ${ra.toFixed(0)} vs ${rb.toFixed(0)} rpm`);
  assert.equal(stock.crank.rom.codes, mb.crank.rom.codes, r.name + ": codes");
  assert.ok(Math.abs(stock.crank.rom.advance - mb.crank.rom.advance) <= 2, r.name + ": advance");
  checks++;
  console.log(`${r.name}: ${pairs} pairs in ${seconds.toFixed(1)} s of model time (${perSec.toFixed(0)}/s, a full set of ` +
    `${MBOX.items.length} every ${(MBOX.items.length / perSec * 1000).toFixed(0)} ms), values = RAM` +
    (races ? ` (${races} changed by an interrupt between load and read)` : "") + `, ` +
    `≈${(share * 100).toFixed(1)} % of instructions; idle ${ra.toFixed(0)} → ${rb.toFixed(0)} rpm, codes ${mb.crank.rom.codes}`);
}
console.log(`PASS mailbox: ${checks} checks, ${roms.length} ROMs, ROM runs on ${pick.map(r => r.name).join(", ")}`);
