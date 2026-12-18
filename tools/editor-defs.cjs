// Определения редактора без браузера: CATALOG, переводы, данные быстрых настроек
// и чистые функции пересчёта, вырезанные из index.html по именам и выполненные в vm.
// Используется генератором XDF (tools/xdf.mjs), его проверкой (tests/xdf.cjs) и тестами Live (tests/live-*.cjs).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EDITOR = path.join(__dirname, "..", "index.html");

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
    if (src[i] !== "{" && src[i] !== "[" && src[i] !== "(") {  // стрелочная функция или выражение — до конца строки
      const end = src.indexOf("\n", i);
      return src.slice(start, end);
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
        if (src.startsWith("()", end)) end += 2;  // const X=(()=>{…})();
        if (src[end] === ";") end++;
        return src.slice(start, end);
      }
    }
  }
  throw new Error(`не закрыто определение ${name}`);
}

function loadEditor(file = EDITOR) {
  const src = fs.readFileSync(file, "utf8");
  const names = [
    // данные
    "ROMSIZE", "SIG", "SIG_P0L", "sigOk", "romKind", "CATALOG", "CEL_CODES", "SPD", "CRC", "EGR", "C29", "CELM", "CCL", "CFGM", "ELD", "TCS",
    // пересчёт
    "ECT_NOTE", "ectC", "ectRaw", "VBAT_DIV", "mapRawKpa", "kpaMapRaw", "mapKpa", "ignZero", "P0L_IDLE", "ignZeroIdle", "ignDeg", "rpmB", "rpmToB", "per2rpm", "rd", "sum", "layout", "UNITS",
    // Live: протокол Ostrich, синхронизация с эмулятором, пересчёт данных ЭБУ
    "LIVE",
    // автотюн топливных карт по ШДК
    "TUNE",
  ];
  const ctx = {
    Math, console, setTimeout, clearTimeout,
    _t: (s, ...a) => String(s).replace(/\{(\d+)\}/g, (_, k) => a[+k]),
  };
  vm.createContext(ctx);
  // ROMSIZE объявлен в одной строке с CKSUM_FIX и CKSUM_FLAG
  const ck = /const ROMSIZE = (0x[0-9A-F]+), CKSUM_FIX = (0x[0-9A-F]+), CKSUM_FLAG = (0x[0-9A-F]+);/.exec(src);
  if (!ck) throw new Error("в index.html нет ROMSIZE/CKSUM_FIX/CKSUM_FLAG");
  let code = `var ROMSIZE=${ck[1]}, CKSUM_FIX=${ck[2]}, CKSUM_FLAG=${ck[3]};\n`;
  for (const n of names.slice(1)) {
    code += grab(src, n).replace(/^(const|let)\s/, "var ") + "\n";
  }
  code += "var __out = {ROMSIZE, CKSUM_FIX, CKSUM_FLAG, SIG, SIG_P0L, romKind, CATALOG, CEL_CODES, SPD, CRC, EGR, C29, CELM, CCL, CFGM, ELD, TCS," +
          " ectC, ectRaw, VBAT_DIV, mapRawKpa, kpaMapRaw, mapKpa, ignZero, ignZeroIdle, ignDeg, rpmB, rpmToB, per2rpm, rd, sum, layout, UNITS, LIVE, TUNE};";
  vm.runInContext(code, ctx);
  const out = ctx.__out;
  out.CATALOG.forEach(t => { t.id = t.a.toString(16).toUpperCase().padStart(4, "0"); });

  const en = /const I18N_EN=(\{.*?\});?<\/script>/s.exec(src) || /const I18N_EN=(\{.*?\});?\n/s.exec(src);
  out.I18N_EN = en ? JSON.parse(en[1]) : {};
  // Значение на экране редактора (единицы включены), как dispNum при S.units = true.
  out.dispNum = (t, raw) => {
    const u = t.u ? out.UNITS[t.u] : null;
    return u ? (u.fn ? u.fn(raw) : raw * u.k) : raw;
  };
  return out;
}

module.exports = {loadEditor, grab, EDITOR};
