// Определения редактора без браузера: CATALOG, переводы, данные быстрых настроек
// и чистые функции пересчёта, вырезанные из index.html по именам и выполненные в vm.
// Используется генератором XDF (tools/xdf.mjs), его проверкой (tests/xdf.cjs) и тестами Live (tests/live-*.cjs).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EDITOR = path.join(__dirname, "..", "index.html");

// Конец выражения: «;» или перевод строки вне скобок и строковых литералов.
function exprEnd(src, i) {
  let depth = 0, str = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (str) {
      if (c === "\\") i++;
      else if (c === str) str = null;
    } else if (c === '"' || c === "'" || c === "`") str = c;
    else if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (depth === 0 && (c === ";" || c === "\n")) return c === ";" ? i + 1 : i;
  }
  throw new Error("выражение не закончено");
}

// Кусок исходника от "const NAME =" / "function NAME(" до конца выражения: по сбалансированным скобкам.
function grab(src, name) {
  const re = new RegExp(`(?:^|\\n)\\s*((?:const|let)\\s+${name}\\s*=|function\\s+${name}\\s*\\()`);
  const m = re.exec(src);
  if (!m) throw new Error(`в index.html нет определения ${name}`);
  let i = m.index + m[0].indexOf(m[1]);
  const start = i;
  if (m[1].startsWith("function")) {
    i = src.indexOf("{", i);
  } else {
    i = src.indexOf("=", i) + 1;
    while (/\s/.test(src[i])) i++;
    if (src[i] !== "{" && src[i] !== "[" && src[i] !== "(") {  // стрелочная функция или выражение — до конца строки,
      const eol = src.indexOf("\n", i), end = exprEnd(src, i);  // а с незакрытыми на ней скобками — до конца выражения
      return src.slice(start, Math.max(eol, end));
    }
  }
  let depth = 0, str = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (str) {
      if (c === "\\") i++;
      else if (c === str) str = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") str = c;
    else if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) {
        let end = i + 1;
        if (/^\s*=>/.test(src.slice(end, end + 8))) return src.slice(start, exprEnd(src, end));  // const f=(a,b)=>…;
        if (src.startsWith("()", end)) end += 2;  // const X=(()=>{…})();
        if (src[end] === ";") end++;
        return src.slice(start, end);
      }
    }
  }
  throw new Error(`не закрыто определение ${name}`);
}

// Цикл верхнего уровня, который дописывает названия и описания к готовому CATALOG (до сборки каталога P0L).
function grabCatalogNotes(src) {
  const head = "\nfor(const t of CATALOG){", a = src.indexOf(head), b = src.indexOf("\n}", a);
  if (a < 0 || b < 0 || src.indexOf(head, a + 1) >= 0) throw new Error("в index.html нет единственного цикла дополнений CATALOG");
  return src.slice(a + 1, b + 2);
}

// P0L names: catalogue (p0lCatalog) and quick-setting profile (featProfile), in the order index.html needs them
const P0L_NAMES = ["HICAM", "MBOX", "P0L_CFG", "P0L_CFG_SITE", "P0L_NOTE", "P0L_NOTE_EGR", "p0lEgrRows", "P0L_TITLES", "P0L_EXTRA", "P0L_ADDR", "P0L_INFERRED", "P0L_N", "P0L_EXTRA2",
  "P0L_G10", "P0L_OWN", "P0L_MAIN", "P0L_EGR_ROW0", "p0lCatalog", "CATALOG_P0L", "p0lBuild", "p0lCfg", "p0lCatalogKey", "P0L_FEAT", "P0L_FEAT_IDS", "P0L_V4", "P0L_CCL", "P0L_MBOX_BODY",
  "P0L_MBOX", "P0L_PATCH", "P0L_PREFIX", "PREFIXMAP", "P0L_CEL_STOCK", "FEAT_P13", "FEATMAP", "fa", "featProfile"];

// opts.p0l = "G50" | "G10": CATALOG and the quick-setting constants (CRC, C29, CELM, CFGM, CCL) of that P0L build,
// as the editor switches them on opening a P0L image; featIds = quick settings available in the build.
// opts.en: texts through the editor's English _t (as with LANG = en), so P0L descriptions built from pieces come out English.
function loadEditor(file = EDITOR, opts = {}) {
  const src = fs.readFileSync(file, "utf8");
  const en = /const I18N_EN=(\{.*?\});?<\/script>/s.exec(src) || /const I18N_EN=(\{.*?\});?\n/s.exec(src);
  const I18N_EN = en ? JSON.parse(en[1]) : {};
  const names = [
    // данные
    "ROMSIZE", "SIG", "SIG_P0L", "sigOk", "romKind", "CATALOG", "CEL_CODES", "SPD", "CRC", "EGR", "C29", "CELM", "CCL", "CFGM", "ELD", "TCS",
    // пересчёт
    "ECT_NOTE", "ectC", "ectRaw", "VBAT_DIV", "mapRawKpa", "kpaMapRaw", "mapKpa", "ignZero", "P0L_IDLE", "ignZeroIdle", "ignDeg", "rpmB", "rpmToB", "rpmShown", "per2rpm", "rd", "sum", "UNITS",
    // когда ЭБУ использует топливные карты; варианты платы; расширенный диапазон и форсунки
    "BOARD_MODEL", "boardVariants", "CFG_VARIANTS", "P0L_CFG", "P0L_CFG_SITE", "p0lBuild", "p0lCfg", "p0lBoard", "FUEL_CODE", "FUEL_MAPS", "byteCurve", "fuelInfo", "fuelEntry", "fuelMapOn", "fuelRowK", "fuelRowCap", "fuelScaled",
    "FUELX", "fuelxState", "fuelxRows", "fuelxEdits", "INJ", "injBytes", "injFactor", "scalePulse", "injEdits",
    "RP_LEVELS", "rpStep", "rpVariant", "layout",
    // Live: протокол Ostrich, синхронизация с эмулятором, пересчёт данных ЭБУ
    "LIVE",
    // автотюн топливных карт по ШДК
    "TUNE",
  ];
  // English _t as in index.html: dictionary, then "context::text", then {n}
  const tEn = (s, ...a) => {
    let r = Object.prototype.hasOwnProperty.call(I18N_EN, s) && I18N_EN[s] ? I18N_EN[s] : s;
    if (r === s) { const c = s.indexOf("::"); if (c > 0) r = s.slice(c + 2); }
    return a.length ? r.replace(/\{(\d+)\}/g, (m, i) => (i < a.length ? String(a[i]) : m)) : r;
  };
  const ctx = {
    Math, console, setTimeout, clearTimeout,
    _t: opts.en ? tEn : (s, ...a) => String(s).replace(/\{(\d+)\}/g, (_, k) => a[+k]),
  };
  vm.createContext(ctx);
  // ROMSIZE объявлен в одной строке с CKSUM_FIX и CKSUM_FLAG
  const ck = /const ROMSIZE = (0x[0-9A-F]+), CKSUM_FIX = (0x[0-9A-F]+), CKSUM_FLAG = (0x[0-9A-F]+);/.exec(src);
  if (!ck) throw new Error("в index.html нет ROMSIZE/CKSUM_FIX/CKSUM_FLAG");
  let code = `var ROMSIZE=${ck[1]}, CKSUM_FIX=${ck[2]}, CKSUM_FLAG=${ck[3]};\n`;
  for (const n of names.slice(1)) {
    code += grab(src, n).replace(/^(const|let)\s/, "var ") + "\n";
  }
  let feat = "null", v4 = "null";
  if (opts.p0l) {
    if (!["G50", "G10"].includes(opts.p0l)) throw new Error(`unknown P0L build ${opts.p0l}`);
    // index.html: ids are set on CATALOG, CATALOG_P13 is CATALOG without "?" entries (grab() keeps only the array literal)
    code += 'CATALOG.forEach(t => { t.id = t.a.toString(16).toUpperCase().padStart(4, "0"); });\n' +
            grabCatalogNotes(src) + '\nvar CATALOG_P13 = CATALOG.filter(t => t.c !== "?");\n';
    for (const n of P0L_NAMES) code += grab(src, n).replace(/^(const|let)\s/, "var ") + "\n";
    code += `featProfile("P0L", "${opts.p0l}"); CATALOG = CATALOG_P0L["${opts.p0l}"];\n`;
    feat = `P0L_FEAT_IDS["${opts.p0l}"]`; v4 = `P0L_V4["${opts.p0l}"]`;
  }
  code += "var __out = {ROMSIZE, CKSUM_FIX, CKSUM_FLAG, SIG, SIG_P0L, romKind, CATALOG, CEL_CODES, SPD, CRC, EGR, C29, CELM, CCL, CFGM, ELD, TCS," +
          " ectC, ectRaw, VBAT_DIV, mapRawKpa, kpaMapRaw, mapKpa, ignZero, ignZeroIdle, ignDeg, rpmB, rpmToB, per2rpm, rd, sum, layout, UNITS, LIVE, TUNE," +
          " fuelInfo, fuelEntry, fuelMapOn, fuelRowK, fuelRowCap, fuelScaled, FUELX, fuelxState, fuelxRows, fuelxEdits, INJ, injFactor, injEdits, rpVariant, boardVariants," +
          ` featIds: ${feat}, p0lVariantByte: ${v4}};`;
  vm.runInContext(code, ctx);
  const out = ctx.__out;
  out.CATALOG.forEach(t => { t.id = t.a.toString(16).toUpperCase().padStart(4, "0"); });
  out.kind = opts.p0l ? "P0L" : "P13";
  out.build = opts.p0l || null;
  out.featIds = out.featIds ? [...out.featIds] : null;   // null: every quick setting (P13)

  out.I18N_EN = I18N_EN;
  // Значение на экране редактора (единицы включены), как dispNum при S.units = true.
  out.dispNum = (t, raw) => {
    const u = t.u ? out.UNITS[t.u] : null;
    return u ? (u.fn ? u.fn(raw) : raw * u.k) : raw;
  };
  return out;
}

module.exports = {loadEditor, grab, EDITOR};
