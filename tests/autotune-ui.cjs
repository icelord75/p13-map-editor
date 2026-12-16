// Run with: node tests/autotune-ui.cjs [romDir]   (playwright-core and CHROMIUM, like the other browser tests)
// Autotune panel under the fuel maps, offline: the synthetic log of tests/autotune.cjs (--csv) is loaded as a file,
// the panel shows the source and the suggested cells, «Apply» writes them (step ≤ 5 %), Ctrl+Z takes them back,
// a changed target moves the suggestion, the targets survive a reload (browser storage), HIGH has its own panel.
"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const url = require("node:url");
const {execFileSync} = require("node:child_process");
const {chromium} = require("playwright-core");

const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const editor = url.pathToFileURL(path.join(__dirname, "..", "index.html")).href;
const csv = execFileSync(process.execPath, [path.join(__dirname, "autotune.cjs"), romDir, "--csv"], {maxBuffer: 1 << 26});

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  let checks = 0;
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
    page.setDefaultTimeout(8000);
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(editor);
    await page.setInputFiles("#fileIn", path.join(romDir, "P13.bin"));
    await page.waitForFunction(() => S.cur);
    await page.evaluate(() => { S.sel = "60AA"; refresh(); });
    await page.waitForSelector(".tunePanel");
    assert.match(await page.locator(".tunePanel .tuneLive").innerText(), /Нет данных/); checks++;
    assert.equal(await page.locator('.tunePanel [data-tn="apply"]').isDisabled(), true); checks++;

    // offline: the log
    await page.setInputFiles(".tunePanel input[type=file]", {name: "log.csv", mimeType: "text/csv", buffer: csv});
    await page.waitForFunction(() => /Источник: лог log\.csv/.test(document.querySelector(".tunePanel .tuneLive").textContent));
    const st = await page.evaluate(() => ({used: TN.tuner.stats.used, btn: document.querySelector('.tunePanel [data-tn="apply"]').textContent,
      sug: TN.tuner.suggestions(S.cur, {maxStep: TN.maxStep, minConf: TN.minConf}).filter(x => x.map === "LOW" && x.new !== x.old).map(x => [x.a, x.old, x.new])}));
    assert.ok(st.used > 300 && st.sug.length >= 5, JSON.stringify(st).slice(0, 200)); checks++;
    assert.equal(st.btn, `Применить (${st.sug.length})`); checks++;
    assert.match(await page.locator(".tunePanel .tuneLive").innerText(), /отброшено: .*холодный двигатель/); checks++;
    if (process.env.SHOT) {   // README screenshot: the panel with the suggestions of the synthetic log
      await page.evaluate(() => { for (const q of ["header.bar", "#liveBar", "#toast"]) { const e = document.querySelector(q); if (e) e.style.display = "none"; }
        document.querySelector(".tunePanel").scrollIntoView({block: "start"}); });
      const bb = await page.locator(".tunePanel").boundingBox();
      // the panel down to the 3800 rpm row is enough: the rows above carry the data of the log
      const rowEnd = await page.evaluate(() => { const r = document.querySelectorAll(".tunePanel .tuneLive tbody tr")[13].getBoundingClientRect(); return r.bottom; });
      await page.screenshot({path: process.env.SHOT, clip: {x: bb.x, y: bb.y, width: bb.width, height: rowEnd - bb.y + 6}});
      await page.evaluate(() => { for (const q of ["header.bar", "#liveBar"]) { const e = document.querySelector(q); if (e) e.style.display = ""; } });
    }
    const cells = await page.locator(".tunePanel .tuneGrid td[data-ra]").evaluateAll(tds => tds.filter(td => td.textContent !== "·").length);
    assert.ok(cells >= st.sug.length, "cells with data shown"); checks++;

    // apply, then undo
    const before = await page.evaluate(a => a.map(x => S.cur[x[0]]), st.sug);
    await page.click('.tunePanel [data-tn="apply"]');
    const after = await page.evaluate(a => a.map(x => S.cur[x[0]]), st.sug);
    assert.deepEqual(after, st.sug.map(x => x[2]), "bytes as suggested"); checks++;
    assert.ok(st.sug.every(([, o, n]) => Math.abs(n / o - 1) <= 0.05 + 0.5 / o), "step ≤ 5 %"); checks++;
    assert.match(await page.evaluate(() => S.undo.at(-1).label), /^автотюн: 60AA/); checks++;
    await page.waitForFunction(() => /Применить \(0\)/.test(document.querySelector('.tunePanel [data-tn="apply"]').textContent), null, {timeout: 3000}); checks++;
    await page.keyboard.press("Control+z");
    assert.deepEqual(await page.evaluate(a => a.map(x => S.cur[x[0]]), st.sug), before, "undo"); checks++;

    // a target change moves the suggestion of its cell; targets survive a reload
    await page.evaluate(() => { TN.tuner.reset(); });
    await page.setInputFiles(".tunePanel input[type=file]", {name: "log.csv", mimeType: "text/csv", buffer: csv});
    await page.waitForFunction(() => TN.tuner.stats.used > 0);
    const mult = () => page.evaluate(() => TN.tuner.acc.LOW.m[63] / TN.tuner.acc.LOW.w[63]);
    const m0 = await mult();
    await page.click(".tunePanel .tuneTargets summary");
    // the sample sat in cell 63 mostly: lowering its target makes the multiplier grow on the next log
    await page.fill('.tunePanel .tuneTargets input[data-i="63"]', "13.0");
    await page.press('.tunePanel .tuneTargets input[data-i="63"]', "Enter");
    await page.evaluate(() => TN.tuner.reset());
    await page.setInputFiles(".tunePanel input[type=file]", {name: "log2.csv", mimeType: "text/csv", buffer: csv});
    await page.waitForFunction(() => /log2\.csv/.test(document.querySelector(".tunePanel .tuneLive").textContent));
    const m1 = await mult();
    assert.ok(m1 > m0 * 1.08, `target 13.0 instead of 14.7: ${m0.toFixed(3)} → ${m1.toFixed(3)}`); checks++;
    await page.reload(); await page.setInputFiles("#fileIn", path.join(romDir, "P13.bin"));
    await page.waitForFunction(() => S.cur); await page.evaluate(() => { S.sel = "60AA"; refresh(); });
    assert.equal(await page.evaluate(() => tuneTuner().targets.LOW[63]), 13); checks++;
    await page.click(".tunePanel .tuneTargets summary"); await page.click('.tunePanel [data-tn="deftgt"]');
    assert.equal(await page.evaluate(() => tuneTuner().targets.LOW[63].toFixed(2)), "14.70"); checks++;

    // HIGH: its own panel; other maps: none
    await page.evaluate(() => { S.sel = "6172"; refresh(); });
    assert.match(await page.locator(".tunePanel h2").innerText(), /HIGH/); checks++;
    await page.evaluate(() => { S.sel = "63F8"; refresh(); });
    assert.equal(await page.locator(".tunePanel").count(), 0); checks++;

    assert.deepEqual(errors, []); checks++;
    console.log(`PASS autotune-ui: ${checks} checks`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
