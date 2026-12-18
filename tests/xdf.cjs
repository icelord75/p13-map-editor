// Run with: node tests/xdf.cjs [romDir]   (default romDir: ../ROM; ROMs stay local)
// Checks xdf/P13.xdf against the editor itself, without a browser:
//  - the file on disk is what tools/xdf.mjs generates now (no stale XDF);
//  - every cell of every table and every constant: the address TunerPro reads
//    (EMBEDDEDDATA address, size, row/column counts, strides) is the address the editor's layout() uses,
//    and the value of the XDF equation equals the editor's displayed value, on every ROM that passes SIG;
//  - axes: RPM periods, load %, RPM byte, MAP kPa, battery volts, as the editor shows them;
//  - CEL flags give the editor's stock mask, patch entries carry the editor's stock/patched bytes.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {loadEditor} = require("../tools/editor-defs.cjs");

const ROOT = path.join(__dirname, "..");
const romDir = process.argv[2] || path.join(ROOT, "..", "ROM");

// ---------------------------------------------------------------- minimal XDF reader

const unesc = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const attrs = s => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], unesc(m[2])]));
const num = v => (v === undefined ? undefined : Number(v));

function readAxis(x) {
  const ed = attrs((/<EMBEDDEDDATA ([^>]*)\/>/.exec(x) || ["", ""])[1]);
  const eq = unesc(/<MATH equation="([^"]*)"/.exec(x)[1]);
  const labels = [...x.matchAll(/<LABEL index="(\d+)" value="([^"]*)"/g)].map(m => unesc(m[2]));
  const count = num((/<indexcount>(\d+)<\/indexcount>/.exec(x) || [])[1]);
  const dec = num((/<decimalpl>(\d+)<\/decimalpl>/.exec(x) || [])[1]);
  return {
    addr: ed.mmedaddress === undefined ? null : Number(ed.mmedaddress),
    bits: num(ed.mmedelementsizebits), rows: num(ed.mmedrowcount), cols: num(ed.mmedcolcount),
    stride: num(ed.mmedmajorstridebits) || 0, lsb: ed.mmedtypeflags === "0x02", eq, labels, count, dec,
  };
}
function readXdf(xml) {
  const desc = b => unesc((/<description>([^<]*)<\/description>/.exec(b) || ["", ""])[1]);
  const title = b => unesc(/<title>([^<]*)<\/title>/.exec(b)[1]);
  const addrOf = b => parseInt(desc(b).slice(0, 6), 16);
  const tables = [...xml.matchAll(/<XDFTABLE [^>]*>([\s\S]*?)<\/XDFTABLE>/g)].map(m => {
    const b = m[1], axes = {};
    for (const a of b.matchAll(/<XDFAXIS id="(\w)"[^>]*>([\s\S]*?)<\/XDFAXIS>/g)) axes[a[1]] = readAxis(a[2]);
    return {title: title(b), addr: addrOf(b), ...axes};
  });
  const consts = [...xml.matchAll(/<XDFCONSTANT [^>]*>([\s\S]*?)<\/XDFCONSTANT>/g)].map(m => ({
    title: title(m[1]), addr: addrOf(m[1]), z: readAxis(m[1])}));
  const flags = [...xml.matchAll(/<XDFFLAG [^>]*>([\s\S]*?)<\/XDFFLAG>/g)].map(m => ({
    title: title(m[1]), addr: Number(attrs(/<EMBEDDEDDATA ([^>]*)\/>/.exec(m[1])[1]).mmedaddress),
    mask: Number(/<mask>([^<]*)<\/mask>/.exec(m[1])[1])}));
  const patches = [...xml.matchAll(/<XDFPATCH [^>]*>([\s\S]*?)<\/XDFPATCH>/g)].map(m => ({
    title: title(m[1]),
    entries: [...m[1].matchAll(/<XDFPATCHENTRY ([^>]*)\/>/g)].map(e => {
      const a = attrs(e[1]);
      const hex = s => (s.match(/../g) || []).map(h => parseInt(h, 16));
      return {a: Number(a.address), size: Number(a.datasize), patch: hex(a.patchdata), base: hex(a.basedata)};
    })}));
  return {tables, consts, flags, patches};
}

// TunerPro equation → number. Only what the generator writes: + - * / ( ) < <= > >= numbers and X.
function evalEq(eq, X) {
  assert.match(eq, /^[0-9X+\-*/().<>=\s]+$/, `unexpected token in equation ${eq}`);
  return Function("X", `"use strict"; return (${eq.replace(/([<>]=?)/g, " $1 ")});`)(X);
}

// Address of element i (columns) / (r, c) the way TunerPro lays it out.
function elemAddr(ax, r, c) {
  const size = ax.bits / 8;
  if (ax.stride) return ax.addr + (r * (ax.cols || 1) + c) * ax.stride / 8;
  return ax.addr + (r * (ax.cols || 1) + c) * size;
}
const readVal = (buf, a, bits) => (bits === 16 ? buf[a] | (buf[a + 1] << 8) : buf[a]);

// ---------------------------------------------------------------- expectations from the editor

function expected(E, t) {
  // [{a, w, v(buf), round}] for cells; axes {x: [...], y: [...]}
  const L = E.layout(t);
  const val = (raw) => (t.u === "ect" ? raw : E.dispNum(t, raw));   // XDF keeps ECT raw (no ln in TunerPro equations)
  const cell = (a, w, rpm = false) => ({a, w, rpm, v: buf => (rpm ? E.per2rpm(E.rd(buf, a, w)) : val(E.rd(buf, a, w)))});
  const rpmB = t.u === "rpmb";
  const xConv = x => (t.x === "RPMb" ? E.rpmB(x) : t.x === "MAP" || t.x === "BARO" ? E.mapKpa(x) : t.x === "VBAT" ? x / E.VBAT_DIV : x);
  const rpmRow = (hi, i) => ({a: (hi ? 0x6028 : 0x6000) + 2 * i, w: 2, rpm: true, v: buf => E.per2rpm(E.rd(buf, (hi ? 0x6028 : 0x6000) + 2 * i, 2))});
  switch (L.kind) {
    case "grid": {
      const cells = [];
      for (let r = 0; r < L.rows; r++) for (let c = 0; c < L.cols; c++) cells.push(cell(t.a + r * L.cols + c, 1));
      return {cells, rows: L.rows, cols: L.cols,
        y: Array.from({length: L.rows}, (_, i) => rpmRow(t.hi, (L.rowOff || 0) + i)),
        x: Array.from({length: 10}, (_, i) => ({a: 0x6050 + i, w: 1, v: buf => buf[0x6050 + i] * 100 / 255}))};
    }
    case "pts":
      return {cells: L.pts.map(p => cell(p.y.a, p.y.w)), rows: 1, cols: L.pts.length, rounded: rpmB,
        x: L.pts.map(p => ({a: p.x.a, w: p.x.w, rpm: t.x === "RPMb", v: buf => xConv(E.rd(buf, p.x.a, p.x.w))}))};
    case "words":
      return {cells: Array.from({length: L.count}, (_, i) => cell(t.a + 2 * i, 2, L.rpm)), rows: 1, cols: L.count};
    case "row":
      if (L.addrs) return {cells: L.addrs.map(a => cell(a, 1)), rows: 1, cols: L.addrs.length};
      return {cells: Array.from({length: L.count}, (_, i) => cell(t.a + i, 1)), rows: 1, cols: L.count, rounded: rpmB,
        x: t.x === "ROW" ? Array.from({length: L.count}, (_, i) => rpmRow(t.hi, i)) : null};
    default:
      return {cells: Array.from({length: t.n}, (_, i) => cell(t.a + i, 1)), rows: 1, cols: t.n, rounded: rpmB};
  }
}

const close = (got, want, rounded) => (rounded ? Math.abs(got - want) <= 0.5 + 1e-9 : Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)));

// ---------------------------------------------------------------- run

(async () => {
  const E = loadEditor();
  const {generate, buildPatches} = await import(pathToFileURL(path.join(ROOT, "tools", "xdf.mjs")).href);
  const xml = fs.readFileSync(path.join(ROOT, "xdf", "P13.xdf"), "utf8");
  assert.equal(xml, generate(E, true), "xdf/P13.xdf is stale: run node tools/xdf.mjs");
  assert.doesNotMatch(xml, /[^\x00-\x7F]/, "xdf/P13.xdf must be plain ASCII");
  const X = readXdf(xml);

  const roms = fs.readdirSync(romDir).filter(f => /\.bin$/i.test(f)).map(f => ({f, buf: fs.readFileSync(path.join(romDir, f))}))
    .filter(r => r.buf.length === E.ROMSIZE && E.SIG.every(([a, b]) => b.every((v, i) => r.buf[a + i] === v)));
  assert(roms.length > 0, `no P13 ROMs in ${romDir}`);

  const byAddr = new Map();
  for (const it of [...X.tables.map(t => ({...t, kind: "table"})), ...X.consts.map(c => ({...c, kind: "const"}))]) {
    assert(!byAddr.has(it.addr), `two XDF items at 0x${it.addr.toString(16)}`);
    byAddr.set(it.addr, it);
  }
  const wanted = E.CATALOG.filter(t => t.c !== "?" && !t.feat);
  assert.equal(byAddr.size, wanted.length, "every visible catalogue entry is one XDF item");

  let cells = 0, axisPts = 0;
  for (const t of wanted) {
    const it = byAddr.get(t.a);
    assert(it, `catalogue ${t.id} is missing from the XDF`);
    const ex = expected(E, t);
    const z = it.z;
    if (it.kind === "const") {
      assert.equal(ex.cells.length, 1, `${t.id}: a constant has one cell`);
    } else {
      assert.equal(z.rows, ex.rows, `${t.id}: rows`);
      assert.equal(z.cols, ex.cols, `${t.id}: cols`);
    }
    // addresses
    ex.cells.forEach((c, k) => {
      const r = Math.floor(k / ex.cols), col = k % ex.cols;
      const a = it.kind === "const" ? z.addr : elemAddr(z, r, col);
      assert.equal(a, c.a, `${t.id}: cell ${k} address`);
      assert.equal(z.bits, 8 * c.w, `${t.id}: cell size`);
      if (c.w === 2) assert(z.lsb, `${t.id}: words are low byte first`);
    });
    // axes
    const axisCheck = (want, ax, name) => {
      if (!want) return;
      assert.equal(ax.count, want.length, `${t.id}: ${name} axis count`);
      want.forEach((p, i) => {
        const a = name === "x" ? elemAddr({...ax, cols: undefined}, 0, i) : elemAddr({...ax, cols: undefined}, 0, i);
        assert.equal(a, p.a, `${t.id}: ${name} axis point ${i} address`);
        assert.equal(ax.bits, 8 * p.w, `${t.id}: ${name} axis size`);
      });
    };
    axisCheck(ex.x, it.x, "x");
    axisCheck(ex.y, it.y, "y");

    for (const {f, buf} of roms) {
      ex.cells.forEach((c, k) => {
        const got = evalEq(z.eq, readVal(buf, c.a, 8 * c.w));
        const want = c.v(buf);
        assert(close(got, want, c.rpm || ex.rounded), `${f} ${t.id} cell ${k}: XDF ${got} vs editor ${want}`);
        cells++;
      });
      for (const [want, ax] of [[ex.x, it.x], [ex.y, it.y]]) {
        if (!want) continue;
        want.forEach((p, i) => {
          const raw = evalEq(ax.eq, readVal(buf, p.a, 8 * p.w));
          const w = p.v(buf);
          if (ax.dec === 0) {
            // integer labels: TunerPro truncates (seen on screen), the editor rounds — they must be equal
            assert.equal(Math.floor(raw), Math.round(w), `${f} ${t.id} axis ${i}: TunerPro shows ${Math.floor(raw)}, editor ${Math.round(w)}`);
          } else {
            assert(close(raw, w, true), `${f} ${t.id} axis ${i}: XDF ${raw} vs editor ${w}`);
          }
          axisPts++;
        });
      }
    }
  }

  // CEL flags reproduce the editor's mask on ROMs whose CEL operands are intact
  for (const {f, buf} of roms) {
    if (!E.CELM.op.every(a => buf[a] === 0xD6)) continue;
    const mask = (buf[E.CELM.a[0]] | buf[E.CELM.a[1]] << 8 | buf[E.CELM.a[2]] << 16 | buf[E.CELM.a[3]] << 24) >>> 0;
    for (const [bit, code] of E.CEL_CODES) {
      const fl = X.flags.find(x => x.title.startsWith(`Code ${code} lights CEL`));
      assert(fl, `flag for code ${code}`);
      assert.equal(!!(buf[fl.addr] & fl.mask), !!((mask >>> (bit - 1)) & 1), `${f}: CEL code ${code}`);
    }
  }
  // ELD / TCS flags sit on the config mask byte
  for (const [name, bit] of [["ELD", E.ELD.bit], ["TCS", E.TCS.bit]]) {
    const fl = X.flags.find(x => x.title.startsWith(name));
    assert(fl && fl.addr === E.CFGM.a && fl.mask === bit, `${name} flag`);
  }
  // patches: the editor's bytes, and which ROMs are stock / already patched
  const P = buildPatches(E);
  assert.equal(X.patches.length, P.length);
  const report = [];
  P.forEach((p, k) => {
    const xp = X.patches[k];
    const plain = v => JSON.parse(JSON.stringify(v));  // editor data comes from another vm realm
    assert.deepEqual(plain(xp.entries.map(e => [e.a, e.base, e.patch])), plain(p.entries.map(e => [e.a, e.base, e.patch])), `patch ${p.key}`);
    xp.entries.forEach(e => assert.equal(e.size, e.patch.length));
    const is = (buf, key) => xp.entries.every(e => e[key].every((v, i) => buf[e.a + i] === v));
    report.push(`${p.key}: stock ${roms.filter(r => is(r.buf, "base")).length}, patched ${roms.filter(r => is(r.buf, "patch")).length}, other ${roms.filter(r => !is(r.buf, "base") && !is(r.buf, "patch")).length}`);
  });

  console.log(`xdf: ${X.tables.length} tables, ${X.consts.length} constants, ${X.flags.length} flags, ${X.patches.length} patches; ` +
    `${roms.length} ROMs, ${cells} cells and ${axisPts} axis points match the editor`);
  console.log("patches on these ROMs — " + report.join("; "));
})().catch(e => { console.error(e.message || e); process.exit(1); });
