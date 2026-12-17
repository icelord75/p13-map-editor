// Run with: node tests/bench-safety.cjs [romDir]   (default romDir: ../ROM; Playwright, Chromium)
// The tools dialog and the bench must not act behind the user's back:
//  - under the open dialog Ctrl+Z and a dropped file do nothing (the models hold the image they started with);
//  - bench keys typed into a number field stay in the field; on a check box or a list they still drive the car;
//  - "clear codes" resets the second firmware too, so two equal images stay equal.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");

const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  let checks = 0;
  try {
    const p = await browser.newPage({locale: "ru-RU"}), errors = [];
    p.on("pageerror", e => errors.push(e.message));
    await p.route(/^https?:/, r => r.abort());
    await p.goto(pathToFileURL(path.resolve(__dirname, "../index.html")).href);
    p.setDefaultTimeout(8000);
    await p.setInputFiles("#fileIn", path.join(romDir, "P13.bin"));
    await p.waitForFunction(() => S.name === "P13.bin");
    const gear = () => p.evaluate(() => document.querySelector('#romTools [data-gear][aria-pressed="true"]')?.dataset.gear);

    // 1. Undo and file drop under the open dialog
    const before = await p.evaluate(() => { const v = S.cur[0x6000]; applyEdits([{a: 0x6000, w: 1, v: v ^ 1}], "test"); return v; });
    assert.equal(await p.evaluate(() => S.undo.length), 1);
    await p.click("#bench");
    await p.waitForFunction(() => document.querySelector("#romTools").open);
    await p.keyboard.press("Control+z");
    assert.equal(await p.evaluate(() => S.undo.length), 1, "Ctrl+Z under the dialog must not undo");
    assert.equal(await p.evaluate(() => S.cur[0x6000]), before ^ 1); checks++;
    const image = Array.from(fs.readFileSync(path.join(romDir, "P13.bin")));
    const drop = () => p.evaluate(bytes => {
      const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array(bytes)], "dropped.bin"));
      document.body.dispatchEvent(new DragEvent("drop", {dataTransfer: dt, bubbles: true, cancelable: true}));
    }, image);
    await drop(); await p.waitForTimeout(300);
    assert.equal(await p.evaluate(() => S.name), "P13.bin", "a file dropped under the dialog must not load"); checks++;

    // 2. Bench keys and fields (the fields sit in folded sections)
    await p.evaluate(() => { for (const sel of ["#forcedMap", '[data-fault="1"]']) document.querySelector("#romTools " + sel).closest("details").open = true; });
    assert.equal(await gear(), "N");
    await p.focus("#forcedMap"); await p.keyboard.type("12");
    assert.equal(await p.inputValue("#forcedMap"), "12");
    assert.equal(await gear(), "N", "digits typed into a number field must not shift"); checks++;
    await p.fill("#forcedMap", "");
    await p.focus('#romTools [data-fault="1"]'); await p.keyboard.press("2");
    assert.equal(await gear(), "2", "on a check box the bench keys work"); checks++;
    const iat = await p.inputValue("#benchIat");
    await p.focus("#benchIat"); await p.keyboard.press("3");
    assert.equal(await gear(), "3", "on a list the bench keys work");
    assert.equal(await p.inputValue("#benchIat"), iat, "and the list keeps its value"); checks++;
    await p.keyboard.press("n"); assert.equal(await gear(), "N");

    // 3. Clear codes: both firmwares (B is the original of the same file)
    await p.click("#keyOn"); await p.click("#crank");
    await p.click("#ecuDiff summary");
    await p.check('#romTools [data-fault="1"]');
    await p.waitForFunction(() => /Коды · [\d, ]*\b3\b/.test(document.querySelector("#benchCodes").textContent), null, {timeout: 20000});
    await p.click("#clearBench");
    await p.waitForFunction(() => /Коды · нет/.test(document.querySelector("#benchCodes").textContent));
    await p.waitForTimeout(1500);
    await p.click("#freeze");
    const diff = await p.innerText("#ecuDiff");
    const pulse = diff.split("\n").find(l => l.startsWith("Впрыск"));
    assert.match(pulse, /Δ\s*[+−-]?0(\.0+)?$/, "B keeps a stored code after clearing: " + pulse); checks++;

    // 4. With the dialog closed undo and drop work again
    await p.evaluate(() => document.querySelector("#romTools").close());
    await p.keyboard.press("Control+z");
    assert.equal(await p.evaluate(() => S.undo.length), 0);
    assert.equal(await p.evaluate(() => S.cur[0x6000]), before); checks++;
    await drop(); await p.waitForFunction(() => S.name === "dropped.bin"); checks++;

    assert.deepEqual(errors, []);
    console.log("PASS bench safety: " + checks + " checks");
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
