// Run with: node tests/live-sim.cjs [romDir]   (default romDir: ../ROM)
// The Live client of index.html against p13live_sim — the P13Live firmware core (Ostrich parser, image,
// auto checksum, trace) on a pseudo-terminal. Needs ../p13live (built here with make if missing).
//  - connect: VV, P V, bank, full read equals the image the simulator started with;
//  - 300 random edits in tables (and reverts) synced one by one, then an independent read by p13live.py;
//  - code bytes are held while the simulator reports bus=on;
//  - upload of a whole image, P I sum equals the mirror;
//  - trace: the simulator reads the addresses of --reads, the client gets exactly those.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawn, execFileSync} = require("node:child_process");
const {loadEditor} = require("../tools/editor-defs.cjs");

const E = loadEditor();
const L = E.LIVE;
const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const P13LIVE = path.join(__dirname, "..", "..", "p13live");
const SIM = path.join(P13LIVE, "firmware", "test", "p13live_sim");
const TOOL = path.join(P13LIVE, "tools", "p13live.py");
const arr = x => Array.from(x);

if (!fs.existsSync(SIM)) execFileSync("make", ["-C", path.dirname(SIM), "p13live_sim"], {stdio: "inherit"});

function roms() {
  return fs.readdirSync(romDir).filter(f => /\.bin$/i.test(f)).sort().map(f => ({name: f, b: new Uint8Array(fs.readFileSync(path.join(romDir, f)))}))
    .filter(r => r.b.length === 0x8000 && E.SIG.every(([a, s]) => s.every((v, i) => r.b[a + i] === v)));
}

// start the simulator; resolve with its Ostrich pty path
function startSim(args) {
  return new Promise((res, rej) => {
    const p = spawn(SIM, args, {stdio: ["ignore", "pipe", "inherit"]});
    let out = "";
    p.stdout.on("data", d => { out += d; const l = out.split("\n"); if (l.length > 2) res({proc: p, ost: l[0], ecu: l[1]}); });
    p.on("error", rej);
    p.on("exit", c => rej(new Error("p13live_sim exited " + c)));
  });
}

// the pty as a LIVE.Bytes stream (raw mode, like Web Serial gives it); non-blocking reads, so close() leaves
// no pending read behind that would steal the reply of the next client (p13live.py)
function openPort(dev) {
  execFileSync("stty", ["-F", dev, "raw", "-echo"]);
  const fd = fs.openSync(dev, fs.constants.O_RDWR | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
  const io = new L.Bytes(async b => {
    const buf = Buffer.from(b);
    for (let off = 0; off < buf.length;) {
      try { off += fs.writeSync(fd, buf, off); } catch (e) { if (e.code !== "EAGAIN") throw e; await new Promise(r => setTimeout(r, 1)); }
    }
  });
  const chunk = Buffer.alloc(8192);
  let open = true;
  (function pump() {
    if (!open) return;
    let n = 0;
    try { n = fs.readSync(fd, chunk, 0, chunk.length, null); } catch (e) { if (e.code !== "EAGAIN") { io.fail(e); return; } }
    if (n > 0) io.feed(chunk.subarray(0, n));
    setTimeout(pump, n > 0 ? 0 : 1);
  })();
  io.close = () => { open = false; fs.closeSync(fd); };
  return io;
}

(async () => {
  const list = roms();
  assert.ok(list.length >= 2, "нужно два ROM P13 в " + romDir);
  const [A, B] = list;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p13live-"));
  const aFile = path.join(tmp, "a.bin");
  const A0 = L.target(A.b, true);
  fs.writeFileSync(aFile, A0);
  let checks = 0;
  const mask = L.dataMask(E.CATALOG);
  const dataAddrs = []; for (let i = 0; i < 0x8000; i++) if (mask[i] && i !== 0x3A) dataAddrs.push(i);
  const procs = [];
  try {
    // ---------------------------------------------------------- connect, read, live edits
    {
      const sim = await startSim([aFile]); procs.push(sim.proc);
      const io = openPort(sim.ost);
      const s = await new L.Session(new L.Ost(io), E.CATALOG).open();
      assert.equal(s.kind, "p13live"); assert.match(s.fw, /P13Live|sim/i);
      assert.equal(s.bus(), "off"); checks++;
      const t0 = Date.now(); await s.pull(); const tRead = Date.now() - t0;
      assert.deepEqual(arr(s.dev), arr(A0), "read equals the image"); checks++;
      const cur = new Uint8Array(A0);
      let seed = 99; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
      let worst = 0;
      for (let k = 0; k < 300; k++) {
        const a = dataAddrs[rnd(dataAddrs.length)];
        for (let j = 0; j < 1 + rnd(4) && a + j < 0x8000; j++) if (mask[a + j] && a + j !== 0x3A) cur[a + j] = rnd(256);
        if (k % 25 === 0) cur.set(A0.subarray(0x6000, 0x6800), 0x6000);    // undo of many cells at once
        const t = Date.now(); await s.sync(cur, true); worst = Math.max(worst, Date.now() - t);
      }
      assert.ok(await s.verify(), "P I sum equals the mirror"); checks++;
      // independent client: p13live.py download
      io.close();
      const out = path.join(tmp, "dl.bin");
      execFileSync("python3", [TOOL, "-p", sim.ost, "download", out], {stdio: "pipe"});
      const got = new Uint8Array(fs.readFileSync(out));
      assert.deepEqual(arr(got), arr(L.target(cur, true)), "device image = editor image with sum fixed"); checks++;
      assert.equal(L.sum8(got), 0); checks++;
      console.log(`sim: 32 KB read in ${tRead} ms, 300 edits synced (slowest ${worst} ms), p13live.py download matches`);

      // ---------------------------------------------------------- whole image upload (ignition off)
      const io2 = openPort(sim.ost);
      const s2 = await new L.Session(new L.Ost(io2), E.CATALOG).open(); await s2.pull();
      const plan = s2.plan(B.b, true);
      assert.ok(plan.code.length > 0 || plan.data.length > 0); checks++;
      await s2.upload(B.b, true);
      assert.ok(await s2.verify()); checks++;
      await s2.pull();
      assert.deepEqual(arr(s2.dev), arr(L.target(B.b, true)), "upload of another ROM"); checks++;
      sim.proc.kill();
    }

    // ---------------------------------------------------------- wideband (P13Live 0.4.0): 2.35 V → AFR 14.70, calibration
    {
      const sim = await startSim(["--wb", "2350", aFile]); procs.push(sim.proc);
      const s = await new L.Session(new L.Ost(openPort(sim.ost)), E.CATALOG).open();
      assert.deepEqual(JSON.parse(JSON.stringify(await s.wb())), {mv: 2350, afr: 14.7}); checks++;
      assert.deepEqual(JSON.parse(JSON.stringify(await s.wbCal())), [10, 20]);
      assert.deepEqual(JSON.parse(JSON.stringify(await s.wbCal(7.35, 22.39))), [7.35, 22.39]);
      assert.equal((await s.wb()).afr, 14.42); checks++;
      await assert.rejects(s.wbCal(14, 14), e => e.code === "nak"); checks++;
      await s.status(); assert.equal(s.info.afr, "1442");
      sim.proc.kill();
    }

    // ---------------------------------------------------------- bus=on: code held
    {
      const sim = await startSim(["--bus", "on", aFile]); procs.push(sim.proc);
      const s = await new L.Session(new L.Ost(openPort(sim.ost)), E.CATALOG).open(); await s.pull();
      assert.equal(s.bus(), "on"); checks++;
      const cur = new Uint8Array(A0); cur[0x0100] ^= 1; cur[0x60AA + 3] ^= 1;
      const sent = await s.sync(cur, true, {allowCode: s.bus() === "off"});
      assert.deepEqual(JSON.parse(JSON.stringify(sent)), {data: 1, code: 0, comp: 0, held: 1}); checks++;
      const dev = await s.ost.readRom();
      assert.equal(dev[0x0100], A0[0x0100], "code byte not written"); assert.equal(dev[0x60AA + 3], cur[0x60AA + 3]);
      assert.equal(L.sum8(dev), 0, "firmware kept the sum"); checks++;
      sim.proc.kill();
    }

    // ---------------------------------------------------------- "fix the checksum" switched off in the editor
    // The firmware still fixes the compensator after a write that found the sum 0; the mirror follows it and the host
    // then writes the byte of the editor, so the device ends up equal to the file and the mirror to the device.
    {
      const sim = await startSim([aFile]); procs.push(sim.proc);
      const s = await new L.Session(new L.Ost(openPort(sim.ost)), E.CATALOG).open(); await s.pull();
      assert.ok(s.auto, "auto compensator on"); assert.equal(L.sum8(s.dev), 0);
      const cur = new Uint8Array(A0);
      for (let k = 0; k < 6; k++) {
        cur[0x60AA + k] = (cur[0x60AA + k] + 1 + k) & 255; cur[0x63F8 + 3 * k] ^= 0x10;   // two runs per sync
        await s.sync(cur, false);
        const dev = await s.ost.readRom();
        assert.deepEqual(arr(dev), arr(cur), `edit ${k}: device = file, sum left as the file has it`);
        assert.deepEqual(arr(s.dev), arr(dev), `edit ${k}: mirror = device`);
        assert.ok(await s.verify(), `edit ${k}: P I sum equals the mirror`);
        const p = s.plan(cur, false);
        assert.ok(!p.data.length && !p.code.length && !p.csumDiff, `edit ${k}: nothing left to send`);
      }
      assert.notEqual(L.sum8(cur), 0); checks++;
      // back to a zero sum by hand: the firmware keeps it from here on and the mirror knows
      cur[0x3A] = (cur[0x3A] - L.sum8(cur) + 256) & 255;
      await s.sync(cur, false); cur[0x60AA + 9] ^= 3;
      await s.sync(cur, false);
      const dev = await s.ost.readRom();
      assert.deepEqual(arr(s.dev), arr(dev), "mirror = device after the firmware fixed the sum again");
      assert.deepEqual(arr(dev), arr(cur), "and the host put the byte of the file back"); checks++;
      sim.proc.kill();
    }

    // ---------------------------------------------------------- trace
    {
      const reads = [0x60AA + 12, 0x60AA + 13, 0x60AA + 22, 0x60AA + 23, 0x1234, 0x63F8 + 40, 0x0F00];
      const rf = path.join(tmp, "reads.txt");
      fs.writeFileSync(rf, reads.map(x => x.toString(16)).join("\n"));
      const sim = await startSim(["--reads", rf, aFile]); procs.push(sim.proc);
      const s = await new L.Session(new L.Ost(openPort(sim.ost)), E.CATALOG).open();
      const got = new Set();
      for (let k = 0; k < 5; k++) for (const a of await s.ost.trace(s.bank, 0x5000, 0x7FFF, 16, 300)) got.add(a);
      assert.deepEqual([...got].sort((x, y) => x - y), reads.filter(a => a >= 0x5000).sort((x, y) => x - y), "trace: exactly the reads in the window"); checks++;
      // trace that never hits: stop path, then normal commands work
      const t = Date.now();
      assert.deepEqual(arr(await s.ost.trace(s.bank, 0x7000, 0x7001, 16, 150)), []); checks++;
      assert.ok(Date.now() - t < 1000);
      assert.equal(await s.ost.emuBank(), 0, "port usable after a stopped trace"); checks++;
      await s.status(); checks++;
      sim.proc.kill();
    }
    console.log(`live-sim: ${checks} checks passed (${A.name}, ${B.name})`);
  } finally {
    for (const p of procs) try { p.kill(); } catch (e) {}
    fs.rmSync(tmp, {recursive: true, force: true});
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
