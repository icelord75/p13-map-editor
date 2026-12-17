// Run with node tests/view3d.cjs /path/to/ROM [editor.html ...]. ROMs stay local.
// 3D view of the 20×10 / 11×10 maps: shown only when the table leaves room beside it,
// draws something, picks a cell by click, rotates by drag, can be hidden and shown again,
// and every map opens without a page error on every ROM in both colour schemes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright-core");
const [romDir = path.resolve(__dirname, "../../ROM"), ...editors] = process.argv.slice(2);
if (!editors.length) editors.push(path.join(__dirname, "../index.html"));

async function check(browser, editor, colorScheme) {
  const page = await browser.newPage({locale:"ru-RU",viewport: {width: 1920, height: 1080}, colorScheme});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route(/^https?:/, r => r.abort());
  await page.goto(pathToFileURL(editor).href);
  await page.evaluate(() => localStorage.removeItem("p13-view3d"));
  const select = id => page.evaluate(id => { S.sel = id; S.cell = null; refresh(); }, id);
  const view = page.locator(".view3d");
  const shown = () => view.isVisible();
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

  const files = fs.readdirSync(romDir).filter(n => /\.bin$/i.test(n));
  assert(files.includes("P13.bin"));
  await page.setInputFiles("#fileIn", path.join(romDir, "P13.bin"));
  await page.waitForFunction(() => S.name === "P13.bin");

  // wide screen: the view stands next to the table and draws pixels
  await select("63F8"); await settle();
  assert(await shown(), "view next to 63F8 on 1920 px");
  const box = await view.boundingBox(), table = await page.locator("#gridTable").boundingBox();
  assert(box.x >= table.x + table.width, "view is to the right of the table");
  const inked = await page.evaluate(() => { const c = document.querySelector(".view3d canvas"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n / (d.length / 4); });
  assert(inked > 0.15, "canvas is drawn: " + inked);

  // click on a node selects that cell in the table
  const node = await page.evaluate(() => document.querySelector(".view3d").probe().find(q => q.r === 6 && q.c === 4));
  const cv = await page.locator(".view3d canvas").boundingBox();
  await page.mouse.click(cv.x + node.x, cv.y + node.y);
  const cur = await page.evaluate(() => [S.cell.r2, S.cell.c2]);
  assert.equal(await page.locator("#gridTable td.cur").getAttribute("data-r"), String(cur[0]));
  assert.deepEqual(cur, [6, 4]);
  assert(await page.evaluate(() => S.cur.every((x, i) => x === S.orig[i])), "click does not edit");

  // Two consecutive selections must both stop on mouseup, including after a canvas click.
  const td=c=>page.locator('#gridTable td[data-r="2"][data-c="'+c+'"]');
  await td(1).click();
  await td(2).hover();
  await page.mouse.down();
  await td(4).hover();
  await page.mouse.up();
  await td(5).hover();
  assert.deepEqual(await page.evaluate(()=>[S.cell.c,S.cell.c2]),[2,4]);

  // drag rotates, double click returns to the home view
  const yaw0 = await page.evaluate(() => V3.yaw);
  await page.mouse.move(cv.x + 40, cv.y + 40); await page.mouse.down();
  await page.mouse.move(cv.x + 140, cv.y + 60, {steps: 5}); await page.mouse.up();
  assert(await page.evaluate(y => Math.abs(V3.yaw - y) > 0.5, yaw0), "drag rotates");
  await page.mouse.dblclick(cv.x + 40, cv.y + 40);
  assert(await page.evaluate(() => V3.yaw === V3_HOME.yaw && V3.zoom === 1));

  // an edit redraws the table and the view stays
  await page.evaluate(() => applyEdits([{a: 0x63F8 + 6 * 10 + 4, w: 1, v: S.cur[0x63F8 + 64] + 1}], "test"));
  await settle();
  assert(await shown(), "view after an edit");
  await page.evaluate(() => undo());

  // hide and show again; the choice is remembered
  await view.locator("button", {hasText: "Скрыть"}).click();
  assert(!(await shown()));
  assert(await page.locator(".show3d").isVisible());
  assert.equal(await page.evaluate(() => localStorage.getItem("p13-view3d")), "off");
  await select("659C"); await settle();
  assert(!(await shown()), "hidden stays hidden on another map");
  await page.locator(".show3d").click();
  assert(await shown());

  // narrow window: no room, neither the view nor its button
  await page.setViewportSize({width: 1280, height: 800}); await settle();
  assert(!(await shown()), "no view at 1280 px");
  assert(!(await page.locator(".show3d").isVisible()));
  await page.setViewportSize({width: 1920, height: 1080}); await settle();
  assert(await shown(), "view back at 1920 px");

  // not a map: no view
  await select("5072"); await settle();
  assert.equal(await view.count(), 0);

  // every map on every ROM
  const grids = await page.evaluate(() => CATALOG.filter(t => !t.feat && layout(t).kind === "grid").map(t => t.id));
  assert(grids.length >= 16, "maps: " + grids.length);
  for (const name of files) {
    await page.setInputFiles("#fileIn", path.join(romDir, name));
    await page.waitForFunction(n => S.name === n, name);
    const vtec = await page.evaluate(() => boardInfo(S.cur).vtec);
    for (const id of grids) {
      await select(id); await settle();
      const unused = !vtec && await page.evaluate(id => HICAM.has(id), id);
      // high-cam maps of a board without VTEC: no view (the RPM axis is 0xFFFF), a note instead
      if (unused) assert(await view.count() === 0 && await page.locator(".unusedNote").count() === 1, name + " " + id);
      else assert(await shown(), name + " " + id);
      assert.deepEqual(errors, [], name + " " + id);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS", editor, colorScheme, files.length, "ROMs,", grids.length, "maps");
  await page.close();
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try { for (const e of editors) for (const scheme of ["light", "dark"]) await check(browser, e, scheme); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
