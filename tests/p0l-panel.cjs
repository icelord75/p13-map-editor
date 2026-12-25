// Run with node tests/p0l-panel.cjs /path/to/ROM [G50|G10]. The «Прогон кода» tab of P0L (button «Эмулятор»): the code of the open
// file runs in the page, with the user's edits. Healthy sensors: engine runs, no codes, mailbox pairs; a broken sensor: the ROM
// stores its code; a wrong sum stops the self-test with 4B; the code clear works; changed start-up code is refused.
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const romDir = process.argv[2] || path.resolve(__dirname, "../../ROM"), only = process.argv[3];

async function check(browser, build, file) {
  const page = await browser.newPage(), errors = [];
  page.setDefaultTimeout(180000);
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(pathToFileURL(path.join(__dirname, "../index.html")).href);
  const img = fs.readFileSync(path.join(romDir, "related-code", file));
  const open = async (buffer, name) => { await page.setInputFiles("#fileIn", {name, mimeType: "application/octet-stream", buffer});
    await page.waitForFunction(n => S.name === n, name); };
  const tab = async () => { await page.evaluate(() => document.querySelector("#romTools").open && document.querySelector("#romTools").close()); await page.click("#bench"); };
  const out = page.locator("#p0lOut");
  const press = async id => { await page.click(id); await page.waitForFunction(() => !document.querySelector("#p0lGo").disabled); return out.innerText(); };

  await open(img, "a.bin");
  await tab();
  assert.equal(await page.locator("#romTools nav .primary").innerText(), "Прогон кода");
  assert(await page.locator("#p0lCcl").isDisabled(), "no code clear in the stock image");
  // the ROM itself stores the code of the broken sensor
  await page.selectOption("#p0lFault", "ect");
  let text = await press("#p0lGo");
  assert(text.includes("мотор работает") && /Коды сейчас\s*6 · ECT/.test(text) && /Коды в памяти\s*6 · ECT/.test(text), build + ": " + text);
  assert(!text.includes("Почтовый ящик"), text);

  // edited file: mailbox, code clear, one changed map cell; the sum is corrected as on download
  await page.evaluate(() => { for (const e of mboxEdits(true)) S.cur[e.a] = e.v; for (const s of CCL.sites) S.cur.set(s.off, s.a); S.cur.set(CCL.body, CCL.code); S.cur[0x6100] ^= 1; });
  await tab();
  const before = await page.evaluate(() => Array.from(S.cur));
  text = await press("#p0lGo");
  assert(text.includes("мотор работает") && /Коды сейчас\s*нет/.test(text) && /Коды в памяти\s*нет/.test(text), build + ": " + text);
  assert(/пар, параметров 19 из 19, ошибок 0/.test(text), build + ": " + text);
  text = await press("#p0lCcl");
  assert(text.includes("Включение зажигания 2: код 6 в памяти") && text.includes("Включение зажигания 3: память пуста") && text.includes("Сброс работает"), build + ": " + text);
  assert.deepEqual(await page.evaluate(() => Array.from(S.cur)), before, "the open image is not changed by the run");

  // wrong sum with the correction off: stop with 4B, no rotation
  await page.evaluate(() => { S.fixCk = false; });
  await tab();
  text = await press("#p0lGo");
  assert(text.includes("код 4B") && text.includes("Сумма байтов"), build + ": " + text);
  await page.evaluate(() => { S.fixCk = true; });
  // no edit of a catalogue table blocks the run: every byte of every table and quick setting
  await open(img, "c.bin");
  assert.deepEqual(await page.evaluate(() => { const bad = [], b = S.cur.slice();
    for (const t of CATALOG) for (const a of t.bytes || Array.from({length: t.n}, (_, i) => t.a + i)) { const v = b[a]; b[a] ^= 1; if (!p0lRun(b)?.known) bad.push(t.id + "@" + hex(a)); b[a] = v; }
    return bad; }), [], build + ": catalogue edits accepted by the run");
  // rev limiter operand edited: the engine still runs
  await page.evaluate(g10 => { const a = g10 ? 0xbcd : 0xbbb; S.cur[a] -= 5; }, build === "G10");
  await tab();
  text = await press("#p0lGo");
  assert(text.includes("мотор работает") && /Коды сейчас\s*нет/.test(text), build + ": " + text);
  // G10 waiting for the start permission: a clear message; G50 has no such wait
  const hold = Buffer.from(img); hold[0x7ff1] = 0; hold[0x7ff2] = build === "G10" ? 15 : 7;
  await open(hold, "hold.bin");
  await tab();
  text = await press("#p0lGo");
  assert(build === "G10" ? text.includes("P0IO.1") : text.includes("мотор работает"), build + ": " + text);
  if (build === "G10") { await page.evaluate(() => { S.cur[0x7ff3] &= ~4; }); await tab(); text = await press("#p0lGo"); assert(text.includes("мотор работает"), text); }
  // closing the dialog stops the check of the code clear
  await open(img, "d.bin");
  await page.evaluate(() => { for (const s of CCL.sites) S.cur.set(s.off, s.a); S.cur.set(CCL.body, CCL.code); S.cur[CCL.code + CCL.nIdx] = 10; });
  await tab();
  assert.equal(await page.evaluate(async () => { const start = resetLab; let runs = 0; resetLab = (...a) => { runs++; return start(...a); };
    document.querySelector("#p0lCcl").click(); while (runs < 2) await new Promise(r => setTimeout(r, 5));
    document.querySelector("#romTools").close(); const at = runs; await new Promise(r => setTimeout(r, 1500)); resetLab = start; return runs - at <= 1; }), true, build + ": stopped on close");
  // other start-up code: refused, buttons off
  const other = Buffer.from(img); other[0x750] ^= 1;
  await open(other, "b.bin");
  await tab();
  assert(await page.locator("#p0lGo").isDisabled());
  assert((await out.innerText()).includes("отличается от проверенного P0L"));
  assert.deepEqual(errors, []);
  console.log("PASS p0l-panel " + build);
  await page.close();
}
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try { for (const [b, f] of [["G50", "P0L-G00.bin"], ["G10", "P0L-G10.bin"]]) if (!only || only === b) await check(browser, b, f); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
