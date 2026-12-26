#!/usr/bin/env node
// XDF для TunerPro RT из определений редактора (CATALOG и быстрые настройки в index.html).
//   node tools/xdf.mjs                 → xdf/P13.xdf, xdf/P0L-G50.xdf, xdf/P0L-G10.xdf (на английском: TunerPro — для всех)
//   node tools/xdf.mjs --no-patches    → без блоков XDFPATCH (если TunerPro на них спотыкается)
// Синтаксис XDF — по определениям, которые сохранял сам TunerPro (образец: VIRUXE/honda-obd1-rom-research,
// public domain). Таблицы, адреса и формулы — только из редактора.
import {createRequire} from "node:module";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const require = createRequire(import.meta.url);
const {loadEditor} = require("./editor-defs.cjs");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, "..", "xdf");

const RPM_LO = 0x6000, RPM_HI = 0x6028, LOAD_AXIS = 0x6050;
const LSB_FIRST = "0x02";   // слова у M66911 — младший байт первым
const OUT_FLOAT = 1, OUT_STRING = 4;

// ---------------------------------------------------------------- формулы

// RPM-байт: удвоение каждые 64 шага от 500 об/мин, внутри октавы линейно. Кусочная форма через
// сравнения (1/0) — её TunerPro умеет обращать при вводе числа (проверено в образце для P28).
function rpmbEq(x = "X") {
  const parts = [];
  for (let k = 0; k < 4; k++) {
    const lo = k ? `(${x}>=${64 * k})` : "";
    const hi = k < 3 ? `(${x}<${64 * (k + 1)})` : "";
    const cond = [lo, hi].filter(Boolean).join("*");
    parts.push(`${500 * 2 ** k}*(1+(${x}-${64 * k})/64)*${cond}`);
  }
  return parts.join("+");
}
// MAP/BARO, кПа: сырое АЦП·0.716 − 5 (формула HOPE), сырое = b/2 + 24 — как mapKpa в редакторе
const MAP_EQ = "(X/2+24)*0.716-5";

const UNIT_EQ = {
  "": {eq: "X", d: 0, unit: ""},
  deg: {eq: "X*60/256", d: 1, unit: "deg"},
  degs: {eq: "(X-128)*60/256", d: 1, unit: "deg"},
  fuel128: {eq: "X/128", d: 4, unit: "x"},
  mul64: {eq: "X/64", d: 2, unit: "x"},
  mul128: {eq: "X/128", d: 2, unit: "x"},
  per: {eq: "1875000/X", d: 0, unit: "rpm"},
  mul256: {eq: "X/256", d: 2, unit: "x"},
  ms4: {eq: "X*0.004", d: 3, unit: "ms"},
  kmh: {eq: "X", d: 0, unit: "km/h"},
  rpmb: {eq: rpmbEq(), d: 0, unit: "rpm"},
  // термистор: нужен логарифм; формулы TunerPro его не обещают — показываем сырые единицы
  ect: {eq: "X", d: 0, unit: "ECT raw"},
};
// абсолютный угол до ВМТ (x − z)·60/256; формула TunerPro не читает карту 0x63F8 из образа, поэтому z — стоковый:
// P13 — 21 (клетка ХХ 85), P0L G50 и G10 — 29 (карта в точке тёплого ХХ, ignZeroIdle в редакторе)
export const IGN_ZERO = {P13: 21, P0L: 29};
const unitEq = (u, kind) => (u === "ign" ? {eq: `(X-${IGN_ZERO[kind]})*60/256`, d: 1, unit: "deg BTDC"} : UNIT_EQ[u] || UNIT_EQ[""]);
const X_EQ = {
  RPMb: {eq: rpmbEq(), d: 0, unit: "rpm"},
  MAP: {eq: MAP_EQ, d: 1, unit: "kPa"},
  BARO: {eq: MAP_EQ, d: 1, unit: "kPa"},
  VBAT: {eq: "X/10.45", d: 1, unit: "V"},
  VSS: {eq: "X", d: 0, unit: "km/h"},
  ECT: {eq: "X", d: 0, unit: "ECT raw"},
  IAT: {eq: "X", d: 0, unit: "IAT raw"},
  dTPS: {eq: "X", d: 0, unit: "dTPS"},
  TPS: {eq: "X", d: 0, unit: "TPS"},
  "": {eq: "X", d: 0, unit: ""},
};
const RPM_WORD = {eq: "1875000/X", d: 0, unit: "rpm"};
const LOAD = {eq: "X*100/255", d: 0, unit: "% load"};

// ---------------------------------------------------------------- XML

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hx = (v, w = 0) => "0x" + v.toString(16).toUpperCase().padStart(w, "0");

function crc16(s) {
  let c = 0xFFFF;
  for (const b of Buffer.from(s)) {
    c ^= b << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
  }
  return c;
}
const usedIds = new Set();
function uid(key) {
  let v = crc16(key) || 1;
  while (usedIds.has(v)) v = (v + 1) & 0xFFFF || 1;
  usedIds.add(v);
  return hx(v);
}

function embedded({addr, bits = 8, rows, cols, stride = 0}) {
  const flags = bits > 8 ? `mmedtypeflags="${LSB_FIRST}" ` : "";
  const a = addr === undefined ? "" : `mmedaddress="${hx(addr)}" `;
  const r = rows ? `mmedrowcount="${rows}" ` : "";
  const c = cols ? `mmedcolcount="${cols}" ` : "";
  return `<EMBEDDEDDATA ${flags}${a}mmedelementsizebits="${bits}" ${r}${c}mmedmajorstridebits="${stride}" mmedminorstridebits="0" />`;
}
const math = (eq, ind) => `${ind}<MATH equation="${esc(eq)}">\n${ind}  <VAR id="X" />\n${ind}</MATH>\n`;

// Ось с данными из ROM (x — столбцы, y — строки). Целые подписи TunerPro не округляет, а отбрасывает
// дробную часть (видно на экране: 2802 вместо 2803 об/мин), поэтому к формуле прибавляется 0,5.
function dataAxis(id, {addr, bits = 8, count, stride = 0}, conv) {
  const counts = id === "x" ? {cols: count} : {rows: count};
  const eq = conv.d === 0 ? `${conv.eq}+0.5` : conv.eq;
  return `    <XDFAXIS id="${id}" uniqueid="0x0">\n` +
    `      ${embedded({addr, bits, ...counts, stride})}\n` +
    `      <units>${esc(conv.unit)}</units>\n` +
    `      <indexcount>${count}</indexcount>\n` +
    `      <decimalpl>${conv.d}</decimalpl>\n` +
    `      <outputtype>${conv.d === 0 ? 2 : OUT_FLOAT}</outputtype>\n` +
    `      <embedinfo type="1" />\n` +
    `      <datatype>0</datatype>\n      <unittype>0</unittype>\n      <DALINK index="0" />\n` +
    math(eq, "      ") +
    `    </XDFAXIS>\n`;
}
// Ось из подписей (нет данных в ROM)
function labelAxis(id, labels, unit = "") {
  return `    <XDFAXIS id="${id}" uniqueid="0x0">\n` +
    `      ${embedded({})}\n` +
    `      <units>${esc(unit)}</units>\n` +
    `      <indexcount>${labels.length}</indexcount>\n` +
    `      <outputtype>${OUT_STRING}</outputtype>\n` +
    `      <datatype>0</datatype>\n      <unittype>0</unittype>\n      <DALINK index="0" />\n` +
    labels.map((v, i) => `      <LABEL index="${i}" value="${esc(v)}" />\n`).join("") +
    math("X", "      ") +
    `    </XDFAXIS>\n`;
}
function zAxis({addr, bits = 8, rows, cols, stride = 0}, conv) {
  const max = bits > 8 ? 65535 : 255;
  return `    <XDFAXIS id="z">\n` +
    `      ${embedded({addr, bits, rows, cols, stride})}\n` +
    `      <units>${esc(conv.unit)}</units>\n` +
    `      <decimalpl>${conv.d}</decimalpl>\n` +
    `      <min>0.000000</min>\n      <max>${max}.000000</max>\n` +
    `      <outputtype>${OUT_FLOAT}</outputtype>\n` +
    math(conv.eq, "      ") +
    `    </XDFAXIS>\n`;
}
function table(key, title, desc, cat, axes) {
  return `  <XDFTABLE uniqueid="${uid(key)}" flags="0x0">\n` +
    `    <title>${esc(title)}</title>\n` +
    `    <description>${esc(desc)}</description>\n` +
    `    <CATEGORYMEM index="0" category="${cat + 1}" />\n` +
    axes.join("") +
    `  </XDFTABLE>\n`;
}
function constant(key, title, desc, cat, {addr, bits}, conv) {
  return `  <XDFCONSTANT uniqueid="${uid(key)}">\n` +
    `    <title>${esc(title)}</title>\n` +
    `    <description>${esc(desc)}</description>\n` +
    `    <CATEGORYMEM index="0" category="${cat + 1}" />\n` +
    `    ${embedded({addr, bits})}\n` +
    `    <units>${esc(conv.unit)}</units>\n` +
    `    <decimalpl>${conv.d}</decimalpl>\n` +
    `    <outputtype>${OUT_FLOAT}</outputtype>\n` +
    `    <datatype>0</datatype>\n    <unittype>0</unittype>\n    <DALINK index="0" />\n` +
    math(conv.eq, "    ") +
    `  </XDFCONSTANT>\n`;
}
function flag(key, title, desc, cat, addr, mask) {
  return `  <XDFFLAG uniqueid="${uid(key)}">\n` +
    `    <title>${esc(title)}</title>\n` +
    `    <description>${esc(desc)}</description>\n` +
    `    <CATEGORYMEM index="0" category="${cat + 1}" />\n` +
    `    ${embedded({addr})}\n` +
    `    <mask>${hx(mask, 2)}</mask>\n` +
    `  </XDFFLAG>\n`;
}
const bytesHex = arr => arr.map(b => b.toString(16).toUpperCase().padStart(2, "0")).join("");
function patch(key, title, desc, cat, entries) {
  return `  <XDFPATCH uniqueid="${uid(key)}">\n` +
    `    <title>${esc(title)}</title>\n` +
    `    <description>${esc(desc)}</description>\n` +
    `    <CATEGORYMEM index="0" category="${cat + 1}" />\n` +
    entries.map(e => `    <XDFPATCHENTRY name="${esc(e.name)}" address="${hx(e.a)}" datasize="${hx(e.patch.length)}"` +
      ` patchdata="${bytesHex(e.patch)}" basedata="${bytesHex(e.base)}" />\n`).join("") +
    `  </XDFPATCH>\n`;
}

// ---------------------------------------------------------------- модель

// Описание элементов XDF без языка: генератор и проверка (tests/xdf.cjs) работают с одним списком.
export function buildModel(E) {
  const items = [];
  const rpmAxisOf = (hi, off, count) => ({addr: (hi ? RPM_HI : RPM_LO) + 2 * off, bits: 16, count});
  for (const t of E.CATALOG) {
    if (t.c === "?" || t.feat) continue;  // назначение не установлено — в редакторе тоже скрыто
    const L = E.layout(t);
    const unit = unitEq(t.u, E.kind);
    const xin = X_EQ[t.x] || X_EQ[""];
    const base = {key: t.id, t};
    if (t.f === "grid" || t.f === "grid11") {
      items.push({...base, kind: "table", rows: L.rows, cols: L.cols,
        y: {data: rpmAxisOf(t.hi, L.rowOff || 0, L.rows), conv: RPM_WORD},
        x: {data: {addr: LOAD_AXIS, count: 10}, conv: LOAD},
        z: {addr: t.a, rows: L.rows, cols: L.cols}, conv: unit});
    } else if (L.kind === "pts") {
      const p = L.pts, stride = p.length > 1 ? (p[1].x.a - p[0].x.a) * 8 : 0;
      items.push({...base, kind: "table", rows: 1, cols: p.length,
        x: {data: {addr: p[0].x.a, bits: 8 * p[0].x.w, count: p.length, stride}, conv: xin},
        z: {addr: p[0].y.a, bits: 8 * p[0].y.w, rows: 1, cols: p.length, stride}, conv: unit});
    } else if (L.kind === "words") {
      const conv = L.rpm ? RPM_WORD : unit;
      if (L.count === 1) items.push({...base, kind: "const", data: {addr: t.a, bits: 16}, conv});
      else items.push({...base, kind: "table", rows: 1, cols: L.count,
        x: {labels: Array.from({length: L.count}, (_, i) => String(i + 1))},
        z: {addr: t.a, bits: 16, rows: 1, cols: L.count}, conv});
    } else if (L.kind === "row" && L.addrs) {  // x2: байты a и a+2
      items.push({...base, kind: "table", rows: 1, cols: 2,
        x: {labels: ["upper", "lower"]},
        z: {addr: t.a, rows: 1, cols: 2, stride: 16}, conv: unit});
    } else if (L.kind === "row" && t.x === "ROW") {
      items.push({...base, kind: "table", rows: 1, cols: L.count,
        x: {data: {...rpmAxisOf(t.hi, 0, L.count), count: L.count}, conv: RPM_WORD},
        z: {addr: t.a, rows: 1, cols: L.count}, conv: unit});
    } else {  // row без оси, raw, schedule
      const n = t.n;
      if (n === 1) items.push({...base, kind: "const", data: {addr: t.a, bits: 8}, conv: unit});
      else items.push({...base, kind: "table", rows: 1, cols: n,
        x: {labels: Array.from({length: n}, (_, i) => String(i + 1))},
        z: {addr: t.a, rows: 1, cols: n}, conv: unit});
    }
  }
  return items;
}

// Есть ли быстрая настройка у этой прошивки (у P0L перенесены не все: P0L_FEAT_IDS в редакторе)
const hasFeat = (E, id) => !E.featIds || E.featIds.includes(id);

export function buildPatches(E) {
  const P = [];
  P.push({key: "CRC", title: "Checksum check (code 4B): disable",
    entries: E.CRC.sites.map(s => ({name: s.off_s, a: s.a, base: s.on, patch: s.off}))});
  // P0L: признак «машина с EGR» — бит 0 байта 4 варианта платы. Ограничителя скорости среди патчей P0L нет: его бит лежит в том же
  // байте, и два патча TunerPro мешали бы друг другу (пороги 0x2BE3/0x2BEB есть среди констант).
  if (E.kind === "P0L") P.push({key: "EGR", title: "EGR: disable (stock board variant, stock speed limiter)",
    entries: [{name: "EGR fitted = 0", a: E.p0lVariantByte, base: [0x89], patch: [0x88]}]});
  else P.push({key: "EGR", title: "EGR: disable",
    entries: E.EGR.patches.map(p => ({name: p.off_s, a: p.a, base: p.on, patch: p.off}))});
  P.push({key: "C43", title: "Code 43: disable",
    entries: [{name: E.C29.off_s, a: E.C29.a, base: E.C29.on, patch: E.C29.off}]});
  if (E.kind !== "P0L") P.push({key: "VMAX", title: "Speed limiter: off (as in USDM)",
    entries: [{name: "0x2EA4 = 255", a: E.SPD.rpm, base: [E.SPD.rpmOn], patch: [255]}]});
  P.push({key: "CCL", title: `Clear trouble codes by ignition cycles (${E.CCL.body[E.CCL.nIdx]} cycles)`,
    entries: [
      ...E.CCL.sites.map(s => ({name: s.off_s, a: s.a, base: s.on, patch: s.off})),
      {name: `code ${hx(E.CCL.code)}`, a: E.CCL.code, base: E.CCL.body.map(() => 0xFF), patch: E.CCL.body},
    ]});
  return P.filter(p => hasFeat(E, p.key));
}

// ---------------------------------------------------------------- XDF

// Файлы и их заголовки. P0L загружается с английскими текстами: описания там склеены из частей, и перевести
// готовую строку по словарю нельзя.
const HOWTO = "Checksum: all 32 KB must sum to 0, compensator byte 0x3A. TunerPro cannot correct a byte in the middle of the ROM: P13Live corrects it live; for a chip, fix it in p13-map-editor or with p13live.py fixsum. With P13Live/Ostrich the 32 KB image sits at 0x8000-0xFFFF of bank 0. RPM byte 255 is shown as 7937 or 7938 rpm, but the ECU reaches it only above about 10,000 rpm: read it as \"never\".";
const p0lFile = build => ({file: `P0L-${build}.xdf`, opts: {p0l: build, en: true},
  title: `Honda P0L-${build} (Accord F20, OKI M66911), 32 KB`, rom: `P0L-${build} ROM, 32 KB`,
  note: `For 37820-P0L-${build} only: the other P0L build keeps some of these items at other addresses. Ignition angles use the stock zero (${IGN_ZERO.P0L}).`});
export const FILES = [
  {file: "P13.xdf", opts: {}, title: "Honda P13 (H22A, OKI M66911), 32 KB", rom: "P13 ROM, 32 KB", note: ""},
  p0lFile("G50"), p0lFile("G10"),
];

// XDF на английском (переводы редактора, I18N_EN) и только в ASCII.
export function generate(E, withPatches) {
  usedIds.clear();
  const tr = s => asciify(E.I18N_EN[s] || s);
  const F = FILES.find(f => (f.opts.p0l || null) === E.build);
  const items = buildModel(E);
  const groups = [...new Set(items.map(i => i.t.g))].sort((a, b) => a.localeCompare(b, "ru", {numeric: true}));
  const catQuick = groups.length, catCel = groups.length + 1;
  const cats = [...groups.map(tr), tr("Быстрые настройки"), "CEL lamp: codes"];
  const conf = c => (c === "~" ? " [probable]" : "");

  let out = `<XDFFORMAT version="1.50">\n  <XDFHEADER>\n    <flags>0x1</flags>\n    <fileversion>1</fileversion>\n` +
    `    <deftitle>${esc(F.title)}</deftitle>\n` +
    `    <description>${esc(["Generated from p13-map-editor (tools/xdf.mjs).", F.note, HOWTO].filter(Boolean).join(" "))}</description>\n` +
    `    <author>p13-map-editor</author>\n    <baseoffset>0</baseoffset>\n` +
    `    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />\n` +
    `    <REGION type="0xFFFFFFFF" startaddress="0x0" size="0x8000" regionflags="0x0" name="Binary File" desc="${esc(F.rom)}" />\n` +
    cats.map((c, i) => `    <CATEGORY index="${hx(i)}" name="${esc(c)}" />\n`).join("") +
    `  </XDFHEADER>\n`;

  for (const it of items) {
    const t = it.t, cat = groups.indexOf(t.g);
    const title = tr(t.t) + conf(t.c);
    const desc = `${hx(t.a, 4)}: ${tr(t.d || "")}`.trim();
    if (it.kind === "const") {
      out += constant(it.key, title, desc, cat, it.data, it.conv);
      continue;
    }
    const xAxis = it.x.data ? dataAxis("x", it.x.data, it.x.conv) : labelAxis("x", it.x.labels);
    const yAxis = it.y ? dataAxis("y", it.y.data, it.y.conv) : labelAxis("y", [""]);
    out += table(it.key, title, desc, cat, [xAxis, yAxis, zAxis(it.z, it.conv)]);
  }

  // Флаги: биты маски конфигурации 0x0FF1 и коды, которые зажигают CEL.
  const fl = [
    {key: "ELD", bit: E.ELD.bit, title: "ELD enabled (clear: run without the load sensor)"},
    {key: "TCS", bit: E.TCS.bit, title: "TCS enabled (clear: traction control off)"},
  ].filter(f => hasFeat(E, f.key));
  for (const f of fl) out += flag(f.key, f.title, `${hx(E.CFGM.a, 4)} & ${hx(f.bit, 2)}`, catQuick, E.CFGM.a, f.bit);
  for (const [bit, code, name] of E.CEL_CODES) {
    const i = bit - 1, a = E.CELM.a[i >> 3], m = 1 << (i & 7);
    const nm = tr(name);
    out += flag(`CEL${code}`, `Code ${code} lights CEL (${nm})`,
      `${hx(a, 4)} & ${hx(m, 2)}`, catCel, a, m);
  }
  if (withPatches) {
    for (const p of buildPatches(E)) out += patch(p.key, p.title, p.entries.map(e => `${hx(e.a, 4)}: ${e.name}`).join("; "), catQuick, p.entries);
  }
  return out + "</XDFFORMAT>\n";
}

// Английский файл — только ASCII: как TunerPro покажет UTF-8, не проверено.
const ASCII = {"≤": "<=", "≥": ">=", "≈": "~", "°": " deg", "×": "x", "…": "...", "–": "-", "—": "-", "→": "->",
  "←": "<-", "Δ": "d", "·": "*", "«": '"', "»": '"', "±": "+/-", "²": "^2", "³": "^3", "µ": "u", "μ": "u",
  "Ω": "Ohm", "⁻": "-", "−": "-", "₁": "1", "₂": "2", "∝": " ~ ", "¹": "1", "½": "1/2", "√": "sqrt", "∆": "d", "≠": "!=", " ": " ", "’": "'", "“": '"', "”": '"'};
export function asciify(s) {
  return s.replace(/[^\x00-\x7F]/g, ch => (ch in ASCII ? ASCII[ch] : "?"));
}

// ---------------------------------------------------------------- запуск

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const withPatches = !process.argv.includes("--no-patches");
  fs.mkdirSync(OUT_DIR, {recursive: true});
  for (const {file, opts} of FILES) {
    const E = loadEditor(undefined, opts);
    const xml = generate(E, withPatches);
    if (/[^\x00-\x7F]/.test(xml)) throw new Error("non-ASCII characters left in the XDF");
    fs.writeFileSync(path.join(OUT_DIR, file), xml);
    const n = k => (xml.match(new RegExp(`<${k} `, "g")) || []).length;
    console.log(`${file}: ${n("XDFTABLE")} tables, ${n("XDFCONSTANT")} constants, ${n("XDFFLAG")} flags, ${n("XDFPATCH")} patches`);
  }
}
