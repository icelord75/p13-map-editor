// Run with: node tests/live.cjs [romDir]   (needs playwright-core and CHROMIUM, like the other browser tests,
// ../p13live (simulator, built here if missing) and ../../OBD1MON (ECU simulator) next to this project)
// Live mode in the browser. navigator.serial is replaced by ports that lead to pseudo-terminals:
// port 0 — p13live_sim (P13Live firmware core), port 1 — its ECU port bridged to obd1mon serve-pty --echo.
//  - Live button: finds the Ostrich port among granted ports, reads the image, «Live» when equal;
//  - cell edit by keyboard, 40 edits + undo/redo reach the device; after disconnect p13live.py reads the same;
//  - trace: the simulator reads chosen cells of 60AA, exactly those are outlined, the caption names rpm and load;
//  - another file: sync stops, differences are listed, «Write the file» uploads it (ignition off);
//  - ignition on: a file with other code is refused, tables still go;
//  - ECU port: values equal OBD1MON decoding of the same frame, CSV log downloads with rows.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const url = require("node:url");
const {spawn, execFileSync} = require("node:child_process");
const {chromium} = require("playwright-core");
const {loadEditor, grab} = require("../tools/editor-defs.cjs");

const E = loadEditor();
const L = E.LIVE;
const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const P13LIVE = path.join(__dirname, "..", "..", "p13live");
const SIM = path.join(P13LIVE, "firmware", "test", "p13live_sim");
const TOOL = path.join(P13LIVE, "tools", "p13live.py");
const OBD = path.join(__dirname, "..", "..", "..", "OBD1MON", "tools");
const editor = url.pathToFileURL(path.join(__dirname, "..", "index.html")).href;
const arr = x => Array.from(x);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!fs.existsSync(SIM)) execFileSync("make", ["-C", path.dirname(SIM), "p13live_sim"], {stdio: "inherit"});

function roms() {
  return fs.readdirSync(romDir).filter(f => /\.bin$/i.test(f)).sort().map(f => ({name: f, file: path.join(romDir, f), b: new Uint8Array(fs.readFileSync(path.join(romDir, f)))}))
    .filter(r => r.b.length === 0x8000 && E.SIG.every(([a, s]) => s.every((v, i) => r.b[a + i] === v)));
}
function spawnLines(cmd, args, n, opts = {}) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, {stdio: ["ignore", "pipe", "inherit"], ...opts});
    let out = "";
    p.stdout.on("data", d => { out += d; const l = out.split("\n"); if (l.length > n) res({proc: p, lines: l.slice(0, n)}); });
    p.on("error", rej);
    p.on("exit", c => rej(new Error(cmd + " exited " + c)));
  });
}

// fake Web Serial in the page; bytes go through bindings to non-blocking pty file descriptors
const FAKE_SERIAL = () => {
  const rx = {};
  class FakePort {
    constructor(id) { this.id = id; this.readable = null; this.writable = null; }
    async open({baudRate}) {
      await window.__serialOpen(this.id, baudRate);
      this.readable = new ReadableStream({start: c => { rx[this.id] = c; }});
      this.writable = new WritableStream({write: chunk => window.__serialWrite(this.id, Array.from(chunk))});
    }
    async close() { await window.__serialClose(this.id); try { rx[this.id].close(); } catch (e) {} this.readable = this.writable = null; }
    getInfo() { return {usbVendorId: 0x2E8A, usbProductId: 0x000A}; }
  }
  const ports = [new FakePort(0), new FakePort(1)];
  window.__rx = (id, bytes) => { if (rx[id]) rx[id].enqueue(new Uint8Array(bytes)); };
  Object.defineProperty(Navigator.prototype, "serial", {configurable: true, get: () => ({
    getPorts: async () => window.__granted ? ports : [],
    requestPort: async () => { window.__granted = true; return ports[window.__pick || 0]; },
  })});
};

(async () => {
  // P12/P14/P39/P50/P51 share the P13 code signature; the test drives a pair of P13 images (as before the HondaOLD samples)
  const list = roms().filter(r => /13/.test(r.name));
  assert.ok(list.length >= 2, "нужно два ROM P13 в " + romDir);
  // two ROMs with different code bytes (not only tables) for the ignition test
  const mask = L.dataMask(E.CATALOG);
  const A = list[0];
  const B = list.find(r => r !== A && r.b.some((v, i) => !mask[i] && i !== 0x3A && v !== A.b[i])) || list[1];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p13live-ui-"));
  const aFile = path.join(tmp, "a.bin");
  fs.writeFileSync(aFile, L.target(A.b, true));   // the simulator starts with A, sum fixed; the browser opens A itself (a snap browser cannot read /tmp)
  const reads = [0x60AA + 51, 0x60AA + 52, 0x60AA + 61, 0x60AA + 62];      // rows 5–6, columns 1–2 of the LOW fuel map
  // mailbox pairs (patches/mailbox.asm): item i, then its value; the stock image never reads there
  const MBOX = require("node:vm").runInNewContext(grab(fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8"), "MBOX").replace(/^const\s/, "var ") + ";MBOX");
  const mbValues = MBOX.items.map((_, i) => (i * 37 + 11) & 255);
  const mbReads = MBOX.items.flatMap((_, i) => [MBOX.idxWin + i, MBOX.valWin + mbValues[i]]);
  const readsFile = path.join(tmp, "reads.txt");
  fs.writeFileSync(readsFile, [...reads, ...mbReads].map(x => x.toString(16)).join(" "));
  const procs = [], fds = {};
  let checks = 0;
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  try {
    const haveObd = fs.existsSync(path.join(OBD, "obd1mon", "ptyserve.py"));
    let ecuPty = null;
    if (haveObd) {
      const ecu = await spawnLines("python3", ["-m", "obd1mon", "serve-pty", "--echo"], 1, {cwd: OBD});
      procs.push(ecu.proc); ecuPty = ecu.lines[0].trim();
    } else console.log("OBD1MON not found — ECU port part skipped");
    async function startSim(extra) {
      const sim = await spawnLines(SIM, [...(ecuPty ? ["--ecu", ecuPty] : []), "--wb", "2350", ...extra, aFile], 2);
      procs.push(sim.proc);
      return {proc: sim.proc, paths: sim.lines.map(s => s.trim())};
    }
    let sim = await startSim(["--reads", readsFile]);

    // fake serial ports of a page -> the current simulator ptys
    async function preparePage(page) {
      await page.exposeBinding("__serialOpen", (src, id) => {
        const dev = sim.paths[id];
        execFileSync("stty", ["-F", dev, "raw", "-echo"]);
        const fd = fs.openSync(dev, fs.constants.O_RDWR | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
        const st = fds[id] = {fd, open: true};
        const buf = Buffer.alloc(8192);
        (function pump() {
          if (!st.open) return;
          let n = 0;
          try { n = fs.readSync(fd, buf, 0, buf.length, null); } catch (e) { if (e.code !== "EAGAIN") return; }
          if (n > 0) page.evaluate(([i, b]) => window.__rx(i, b), [id, arr(buf.subarray(0, n))]).catch(() => {});
          setTimeout(pump, n > 0 ? 0 : 1);
        })();
      });
      await page.exposeBinding("__serialWrite", async (src, id, bytes) => {
        const b = Buffer.from(bytes);
        for (let off = 0; off < b.length;) {
          try { off += fs.writeSync(fds[id].fd, b, off); } catch (e) { if (e.code !== "EAGAIN") throw e; await sleep(1); }
        }
      });
      await page.exposeBinding("__serialClose", (src, id) => { const st = fds[id]; if (st && st.open) { st.open = false; fs.closeSync(st.fd); } });
      await page.addInitScript(FAKE_SERIAL);
    }
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}, acceptDownloads: true});
    page.setDefaultTimeout(8000);
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    const dialogs = []; page.on("dialog", d => { dialogs.push(d.message()); d.accept(); });
    await preparePage(page);
    await page.goto(editor);
    await page.setInputFiles("#fileIn", A.file);
    await page.evaluate(() => { S.sel = "60AA"; refresh(); });
    const barText = () => page.locator("#liveBar").innerText();
    const waitState = (st, timeout = 8000) => page.waitForFunction(st => LV.state === st, st, {timeout})
      .catch(async e => { const st2 = await page.evaluate(() => [LV.state, LV.msg, LV.diff && LV.diff.data, LV.diff && LV.diff.code, LV.diff && LV.diff.none, !!LV.sess, LV.sess && !!LV.sess.dev].join(" ")); throw new Error(`waiting for ${st}: ${st2}; errors ${errors.join("; ")}`); });

    // ---------------------------------------------------------- connect (first time: chooser)
    await page.click("#liveBtn");
    await waitState("live");
    assert.match(await barText(), /Live:/); assert.match(await barText(), /P13Live/); checks++;
    // edit a cell with the keyboard
    const cell = page.locator('#gridTable td[data-r="3"][data-c="4"]');
    const before = await page.evaluate(() => S.cur[0x60AA + 34]);
    await cell.click(); await page.keyboard.press("+"); await page.keyboard.press("+");
    await page.waitForFunction(b => S.cur[0x60AA + 34] !== b, before);
    // 40 edits in several tables, then undo 5 times and redo 2
    await page.evaluate(() => {
      let seed = 3; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
      const ids = ["60AA", "6172", "63F8", "659C"];
      for (let k = 0; k < 40; k++) { const t = CATALOG.find(x => x.id === ids[k % 4]); const a = t.a + rnd(t.n); applyEdits([{a, w: 1, v: rnd(256)}], "test " + k); }
    });
    for (let k = 0; k < 5; k++) await page.keyboard.press("Control+z");
    for (let k = 0; k < 2; k++) await page.keyboard.press("Control+y");
    await page.waitForFunction(() => !LV.flushing, null, {timeout: 5000});
    await sleep(300);
    const want1 = await page.evaluate(() => Array.from(LIVE.target(S.cur, S.fixCk)));
    // ---------------------------------------------------------- trace highlight
    // the reads arrive in several polls: wait for all of them, the exact set is compared below
    await page.waitForFunction(n => document.querySelector("#gridTable td.trc1") && document.querySelectorAll("#gridTable td.trc1, #gridTable td.trc2").length >= n, reads.length, {timeout: 8000});
    const lit = await page.evaluate(() => [...document.querySelectorAll("#gridTable td.trc1, #gridTable td.trc2")].map(td => +td.dataset.ra).sort((a, b) => a - b));
    assert.deepEqual(lit, reads, "trace: exactly the cells the ECU reads"); checks++;
    const cap = await page.locator(".trcInfo").innerText();
    assert.match(cap, /Читается: ≈\d+ об\/мин, нагрузка ≈\d+%/); checks++;
    // rows 5..6 -> between axis rpm 5 and 6
    const rpmAx = await page.evaluate(() => rpmAxis(S.cur, false));
    const rpmCap = +/≈(\d+) об/.exec(cap)[1];
    assert.ok(rpmCap >= Math.min(rpmAx[5], rpmAx[6]) - 10 && rpmCap <= Math.max(rpmAx[5], rpmAx[6]) + 10, `caption rpm ${rpmCap} between ${rpmAx[5]} and ${rpmAx[6]}`); checks++;
    // trace off clears the outline
    await page.locator('#liveBar input[data-lv="trace"]').uncheck();
    await page.waitForFunction(() => !document.querySelector("#gridTable td.trc1, #gridTable td.trc2"), null, {timeout: 3000}); checks++;

    // ---------------------------------------------------------- ECU port and CSV
    if (haveObd) {
      await page.click('#liveBar button[data-lv="ecu"]');
      await page.waitForFunction(() => LV.ecu.n >= 5, null, {timeout: 8000});
      const d = await page.evaluate(() => Array.from(LV.ecu.last.d));
      assert.equal(d.length, 0x3C); checks++;
      const py = `
import json, sys
sys.path.insert(0, ${JSON.stringify(OBD)})
from obd1mon.params import decode_live
print(json.dumps({v.key: v.value for v in decode_live(dict(enumerate(json.loads(sys.argv[1]))))}))`;
      const ref = JSON.parse(execFileSync("python3", ["-I", "-c", py, JSON.stringify(d)]).toString());
      const shown = await page.evaluate(d => LIVE.decodeEcu(Uint8Array.from(d)), d);
      assert.ok(Math.abs(shown.rpm - ref.rpm) < 1e-9 && Math.abs(shown.map - ref.map) < 1e-9, "ECU values as OBD1MON"); checks++;
      assert.match(await page.locator("#lvVals").innerText(), /Обороты \d+ об\/мин/); checks++;
      // wideband from the simulator (--wb 2350): AFR on the strip and in the operating point caption
      await page.waitForFunction(() => /AFR 14\.70 \(λ 1\.000\)/.test(document.querySelector("#lvVals").textContent), null, {timeout: 5000});
      await page.waitForFunction(() => /; AFR 14\.70$/.test(document.querySelector(".lvpInfo").textContent), null, {timeout: 3000}); checks++;
      // operating point from ECU data: the outlined cells = an independent calculation from the same frame and the ROM axes
      const snap = await page.evaluate(() => {
        liveHighlight();
        const t = CATALOG.find(x => x.id === "60AA");
        return {d: Array.from(LV.ecu.last.d), rom: Array.from(S.cur.slice(0x6000, 0x6060)), base: t.a,
          cells: [...document.querySelectorAll("#gridTable td.lvp")].map(td => +td.dataset.ra).sort((a, b) => a - b),
          cap: document.querySelector(".lvpInfo").textContent};
      });
      {
        const rd16 = a => snap.rom[a - 0x6000] | snap.rom[a - 0x6000 + 1] << 8;
        const per = snap.d[0] << 8 | snap.d[1];
        const ax = Array.from({length: 20}, (_, i) => rd16(0x6000 + 2 * i));
        const load = Math.max(0, Math.min(255, (snap.d[0x12] - 24) * 2));
        const la = snap.rom.slice(0x50, 0x5A);
        let r; if (per >= ax[0]) r = 0; else if (per <= ax[19]) r = 19; else { const i = ax.findIndex((p, k) => k < 19 && p >= per && per > ax[k + 1]); r = i + (ax[i] - per) / (ax[i] - ax[i + 1]); }
        let c; if (load <= la[0]) c = 0; else if (load >= la[9]) c = 9; else { const j = la.findIndex((x, k) => k < 9 && x <= load && load < la[k + 1]); c = j + (load - la[j]) / (la[j + 1] - la[j]); }
        const want = new Set();
        for (const rr of [Math.floor(r), Math.ceil(r)]) for (const cc of [Math.floor(c), Math.ceil(c)]) want.add(snap.base + rr * 10 + cc);
        assert.deepEqual(snap.cells, [...want].sort((a, b) => a - b), `operating point cells (period ${per}, load ${load})`); checks++;
        assert.match(snap.cap, /^По данным ЭБУ: \d+ об\/мин, MAP -?\d+ кПа → нагрузка ≈\d+%; VTEC (вкл|выкл)/); checks++;
      }
      // 3D: trace dots = outlined cells, the ring is drawn; nothing live after the ECU port and trace stop
      await page.locator('#liveBar input[data-lv="trace"]').check();
      await page.waitForFunction(() => document.querySelectorAll("#gridTable td.trc1").length > 0);
      const v3 = await page.evaluate(() => {
        const box = document.querySelector(".view3d"); if (!box || box.hidden) return null;
        liveHighlight(); box._draw();
        const lit = [...document.querySelectorAll("#gridTable td.trc1, #gridTable td.trc2")].length;
        return {lit, dots: box._liveDots, op: box._liveOp};
      });
      assert.ok(v3, "3D view shown"); assert.equal(v3.dots, v3.lit, "3D trace dots = outlined cells"); assert.ok(v3.op, "3D operating point"); checks++;
      if (process.env.SHOT) {   // README screenshot: trace and ECU data together
        await page.locator('#liveBar input[data-lv="trace"]').check();
        await page.waitForFunction(() => document.querySelectorAll("#gridTable td.trc1").length > 0);
        await sleep(300);
        await page.screenshot({path: process.env.SHOT, clip: {x: 0, y: 0, width: 1440, height: 760}});
        await page.locator('#liveBar input[data-lv="trace"]').uncheck();
      }
      await page.evaluate(() => { const o = URL.createObjectURL; URL.createObjectURL = b => { window.__blob = b; return o.call(URL, b); }; });
      await page.click('#liveBar button[data-lv="rec"]');
      await sleep(1200);
      const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#liveBar button[data-lv="rec"]')]);
      // the file itself may be out of reach (a snap browser keeps downloads in its own /tmp): read the Blob the page made
      const csv = (await page.evaluate(() => window.__blob.text())).trim().split("\n");
      assert.equal(csv[0], L.csvHeader()); assert.ok(csv.length > 5, "CSV rows: " + csv.length); checks++;
      assert.match(dl.suggestedFilename(), /^P13-log-\d{8}-\d{6}\.csv$/); checks++;
      assert.equal(csv[1].split(",")[csv[0].split(",").indexOf("afr")], "14.70", "AFR in the CSV"); checks++;
      // calibration from the bar: 7.35–22.39 → 14.42
      await page.fill('#liveBar input[data-lv="wb0"]', "7.35");
      await page.fill('#liveBar input[data-lv="wb5"]', "22.39");
      await page.click('#liveBar button[data-lv="wbset"]');
      await page.waitForFunction(() => /AFR 14\.42/.test(document.querySelector("#lvVals").textContent), null, {timeout: 5000}); checks++;
      // autotune online: the panel under 60AA gathers from the ECU port and the wideband (14.42 against the target 14.7,
      // warm idle of the ECU simulator, speed 0) and auto-applies at the stop
      await page.evaluate(() => { S.sel = "60AA"; refresh(); });
      await page.locator('.tunePanel [data-tn="auto"]').check();
      // the drive of the simulator (a 24 s loop: idle and a cruise at 3000 rpm are steady) with the MAP threshold out of reach:
      // the ECU would not use the map, so nothing may be learned from it
      const thr = v => page.evaluate(v => { const ed = []; for (let i = 0; i < 8; i++) ed.push({a: 0x5267 + 2 * i + 1, w: 1, v});
        for (let i = 0; i < 200; i++) ed.push({a: 0x60AA + i, w: 1, v: 150}); applyEdits(ed, "test: MAP threshold " + v); }, v);
      await thr(255); await page.evaluate(() => { if (TN.tuner) TN.tuner.reset(); });
      await page.waitForFunction(() => (TN.tuner?.stats.rejected.noMap || 0) > 5, null, {timeout: 28000});
      assert.equal(await page.evaluate(() => TN.tuner.stats.used), 0, "no sample is used while the map is not in use"); checks++;
      // a stop with nothing to apply must not start the pause of 2 minutes between the changes
      await page.evaluate(() => { const f = tuneApply; window.__empty = 0; window.tuneApply = (...a) => { const n = f(...a); if (!n) window.__empty++; return n; }; });
      await page.waitForFunction(() => window.__empty > 0, null, {timeout: 60000});
      assert.ok(await page.evaluate(() => TN.lastAuto < 0), "an empty stop does not start the pause"); checks++;
      // threshold 0: always in use (cells inside the working range)
      await thr(0);
      await page.waitForFunction(() => S.undo.some(u => /^автотюн: на остановке/.test(u.label)), null, {timeout: 60000});
      const tuned = await page.evaluate(() => { const u = S.undo.find(u => /^автотюн: на остановке/.test(u.label));
        return {rec: u.rec, used: TN.tuner.stats.used, src: TN.src}; });
      assert.equal(tuned.src, "Live");
      assert.ok(tuned.rec.length >= 1 && tuned.rec.every(([a, o, n]) => a >= 0x60AA && a < 0x60AA + 200 && n < o && n >= Math.round(o * 0.95)),
        "leaner by at most 5 %: " + JSON.stringify(tuned.rec)); checks++;
      await page.locator('.tunePanel [data-tn="auto"]').uncheck();
      await page.waitForFunction(() => !LV.flushing);
      const dev = await page.evaluate(a => LV.sess.ost.read(a - 0, 1).then(b => b[0]), tuned.rec[0][0]);
      assert.equal(dev, tuned.rec[0][2], "the change reached the emulator"); checks++;
      console.log(`autotune online: ${tuned.used} samples, ${tuned.rec.length} cells changed at the stop`);
      const hz = await page.evaluate(() => LV.ecu.hz);
      console.log(`ECU port: ${csv.length - 1} CSV rows in 1.2 s, ${hz.toFixed(1)} Hz`);
      await page.click('#liveBar button[data-lv="ecu"]');
      await page.locator('#liveBar input[data-lv="trace"]').uncheck();
      await page.waitForFunction(() => !document.querySelector("#gridTable td.lvp") && !document.querySelector(".lvpInfo").textContent);
      await sleep(400);
      assert.equal(await page.evaluate(() => document.querySelector(".view3d")._liveDrawn), false, "3D cleared after stop"); checks++;
    }

    // ---------------------------------------------------------- mailbox: the quick setting into the emulator, data from the trace
    await page.evaluate(() => applyEdits(mboxEdits(true), "mailbox"));
    await page.waitForFunction(() => LV.mb && LV.mb.cycles >= 2 && !LV.flushing && !LV.held, null, {timeout: 8000});
    const mbox = await page.evaluate(() => { liveHighlight(); renderLiveVals(); const D = liveData();
      return {src: D.src, d: Array.from(D.d), have: [...D.have].sort((a, b) => a - b), text: document.querySelector("#lvVals").textContent,
        bar: document.querySelector("#liveBar").textContent, op: !!document.querySelector("#gridTable td.lvp")}; });
    assert.equal(mbox.src, "mbox");
    MBOX.items.forEach(([, pid], i) => assert.equal(mbox.d[pid], mbValues[i], `mailbox item ${i} (PID ${pid.toString(16)})`));
    assert.deepEqual(mbox.have, JSON.parse(JSON.stringify(MBOX.items.map(x => x[1]).sort((a, b) => a - b)))); checks++;
    assert.match(mbox.text, /почтовый ящик: [\d.]+ наборов\/с/); assert.match(mbox.text, /Скорость — км\/ч/, "speed is not in the mailbox"); checks++;
    assert.match(mbox.bar, /почтовый ящик в образе/); assert.ok(mbox.op, "operating point from mailbox data"); checks++;
    {
      await page.evaluate(() => { const o = URL.createObjectURL; URL.createObjectURL = b => { window.__blob = b; return o.call(URL, b); }; });
      await page.click('#liveBar button[data-lv="rec"]');
      await sleep(1000);
      await Promise.all([page.waitForEvent("download"), page.click('#liveBar button[data-lv="rec"]')]);
      const csv = (await page.evaluate(() => window.__blob.text())).trim().split("\n"), head = csv[0].split(",");
      assert.ok(csv.length > 2, "mailbox CSV rows " + csv.length);
      const row = csv[1].split(",");
      assert.equal(row[head.indexOf("vss")], "", "no speed in the mailbox CSV");
      assert.equal(row[head.indexOf("map")], String(+(mbValues[9] * 0.716 - 5).toFixed(1))); checks++;
    }

    // ---------------------------------------------------------- disconnect; independent read
    await page.waitForFunction(() => !LV.flushing, null, {timeout: 5000});
    const want2 = await page.evaluate(() => Array.from(LIVE.target(S.cur, S.fixCk)));   // keyboard edits, undo/redo and the mailbox patch
    await page.click('#liveBar button[data-lv="off"]');
    await waitState("off");
    const dl1 = path.join(tmp, "dl1.bin");
    execFileSync("python3", [TOOL, "-p", sim.paths[0], "download", dl1], {stdio: "pipe"});
    assert.deepEqual(arr(fs.readFileSync(dl1)), want2, "device = editor image after keyboard edits, undo, redo and the mailbox patch"); checks++;
    assert.notDeepEqual(want1, want2);

    // ---------------------------------------------------------- reconnect (granted port), another file -> diff -> write
    await page.click("#liveBtn");
    await waitState("live");
    await page.setInputFiles("#fileIn", B.file);
    await waitState("diff");
    if (process.env.SHOT_DIFF) await page.screenshot({path: process.env.SHOT_DIFF, clip: {x: 0, y: 0, width: 1440, height: 161}});
    const t = await barText();
    assert.match(t, /отличается/); assert.match(t, /байт кода: [1-9]/); checks++;
    await page.click('#liveBar button[data-lv="push"]');
    const pushT0 = Date.now();
    await waitState("live", 60000);   // the whole B image goes through the simulated port: time grows with the bytes that differ
    console.log("push A → B:", B.name, Date.now() - pushT0, "ms");
    await page.click('#liveBar button[data-lv="off"]'); await waitState("off");
    const dl2 = path.join(tmp, "dl2.bin");
    execFileSync("python3", [TOOL, "-p", sim.paths[0], "download", dl2], {stdio: "pipe"});
    assert.deepEqual(arr(fs.readFileSync(dl2)), arr(L.target(B.b, true)), "other ROM written"); checks++;

    // ---------------------------------------------------------- P0L (Accord F20): same Live path, its own tables
    const P0L = path.join(romDir, "related-code", "P0L-G00.bin");
    if (fs.existsSync(P0L)) {
      await page.click("#liveBtn"); await waitState("live");
      await page.setInputFiles("#fileIn", P0L);
      await waitState("diff");
      // the session now splits data and code by the P0L catalogue: rev limiter table 0x5AA3 is data, not code
      assert.equal(await page.evaluate(() => [S.kind, LV.sess.mask[0x5AA3], LV.sess.mask[0x5403]].join()), "P0L,1,0"); checks++;
      await page.click('#liveBar button[data-lv="push"]'); await waitState("live");
      await page.evaluate(() => { S.sel = "60AA"; refresh(); applyEdits([{a: 0x5AA3, w: 2, v: 280}, {a: 0x60AA + 12, w: 1, v: (S.cur[0x60AA + 12] + 5) & 255}], "p0l"); });
      assert.equal(await page.locator(".tunePanel").count(), 1, "autotune under the P0L fuel map"); checks++;
      await page.waitForFunction(() => !LV.flushing, null, {timeout: 5000}); await sleep(300);
      const want3 = await page.evaluate(() => Array.from(LIVE.target(S.cur, S.fixCk)));
      await page.click('#liveBar button[data-lv="off"]'); await waitState("off");
      const dl3 = path.join(tmp, "dl3.bin");
      execFileSync("python3", [TOOL, "-p", sim.paths[0], "download", dl3], {stdio: "pipe"});
      assert.deepEqual(arr(fs.readFileSync(dl3)), want3, "P0L image and its edits reach the device"); checks++;
      assert.equal(fs.readFileSync(dl3).readUInt16LE(0x5AA3), 280);
    } else console.log("P0L-G00.bin not found — P0L part skipped");
    sim.proc.kill(); await sleep(100);

    // ---------------------------------------------------------- ignition on: code refused, tables go
    sim = await startSim(["--bus", "on"]);
    await page.setInputFiles("#fileIn", A.file);
    await page.click("#liveBtn");
    await waitState("live");
    assert.match(await barText(), /зажигание вкл\./); checks++;
    await page.setInputFiles("#fileIn", B.file);
    await waitState("diff");
    await page.click('#liveBar button[data-lv="push"]');
    await page.waitForFunction(() => /Выключите зажигание/.test(document.querySelector("#toast").textContent));
    assert.equal(await page.evaluate(() => LV.state), "diff", "refused, still out of sync"); checks++;
    // take the image from the emulator, edit a table and a code byte: the table goes, the code byte waits
    await page.click('#liveBar button[data-lv="pull"]');
    await waitState("live");
    await page.evaluate(() => { applyEdits([{a: 0x60AA + 7, w: 1, v: (S.cur[0x60AA + 7] + 9) & 255}, {a: 0x0100, w: 1, v: S.cur[0x0100] ^ 1}], "t"); });
    await page.waitForFunction(() => LV.held === 1 && !LV.flushing);
    assert.match(await barText(), /Ждут выключения зажигания: 1 байт/); checks++;
    const devNow = await page.evaluate(() => LV.sess.ost.readRom().then(b => Array.from(b)));
    const curNow = await page.evaluate(() => Array.from(S.cur));
    assert.equal(devNow[0x60AA + 7], curNow[0x60AA + 7]); assert.notEqual(devNow[0x0100], curNow[0x0100]);
    assert.equal(L.sum8(devNow), 0, "device sum 0 with the code byte held"); checks++;

    // ---------------------------------------------------------- English interface
    await page.click('#liveBar button[data-lv="off"]'); await waitState("off");
    const en = await browser.newPage({viewport: {width: 1440, height: 1000}, locale: "en-US"});
    en.on("pageerror", e => errors.push(e.message));
    await preparePage(en);
    await en.goto(editor);
    await en.setInputFiles("#fileIn", B.file);
    await en.click("#liveBtn");
    await en.waitForFunction(() => LV.state === "diff");
    if (haveObd) { await en.click('#liveBar button[data-lv="ecu"]'); await en.waitForFunction(() => LV.ecu.n >= 3); await sleep(400); }
    const enText = await en.locator("#liveBar").innerText();
    assert.match(enText, /differs from the file/); assert.doesNotMatch(enText, /[А-Яа-яЁё]/, "English bar: " + enText); checks++;
    await en.close();

    assert.deepEqual(errors, [], "no page errors"); checks++;
    console.log(`live: ${checks} checks passed (${A.name}, ${B.name}${dialogs.length ? ", dialogs: " + dialogs.length : ""})`);
  } finally {
    await browser.close();
    for (const p of procs) try { p.kill(); } catch (e) {}
    for (const st of Object.values(fds)) if (st.open) try { fs.closeSync(st.fd); } catch (e) {}
    fs.rmSync(tmp, {recursive: true, force: true});
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
