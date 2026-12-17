// Run with: node tests/live-proto.cjs [romDir]   (default romDir: ../ROM)
// Live mode without a browser and without a device: the LIVE block of index.html in a vm.
//  - Ostrich 2.0 frames byte for byte (as p13live/tools/p13live.py and the firmware expect them);
//  - runs of changed bytes, sync rules (data now, code held, compensator last), the P13Live auto checksum;
//  - reply parsing with timeouts: P replies with length 0x3F, trace stop races, ECU replies with echo;
//  - ECU conversions against OBD1MON (Python) on random frames, when ../../OBD1MON is present.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {loadEditor} = require("../tools/editor-defs.cjs");

const E = loadEditor();
const L = E.LIVE;
const romDir = process.argv[2] || path.join(__dirname, "..", "..", "ROM");
const arr = x => Array.from(x);
const hexs = x => arr(x).map(b => b.toString(16).padStart(2, "0")).join(" ");
let checks = 0;
const plain = x => JSON.parse(JSON.stringify(x === undefined ? null : x));   // vm arrays come from another realm
const eq = (a, b, m) => { assert.deepEqual(plain(a), plain(b), m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

// ------------------------------------------------------------------ frames
eq(hexs(L.F.version()), "56 56");
eq(hexs(L.F.write(0x60AA, [1, 2, 3])), "57 03 e0 aa 01 02 03 ea", "W: address 0x8000+a, length, checksum");
eq(hexs(L.F.read(0x003A, 1)), "52 01 80 3a 0d");
eq(hexs(L.F.zread(0, 16)), "5a 52 10 00 80 3c", "ZR 16 pages from 0x8000");
eq(hexs(L.F.zread(0x70, 16)), "5a 52 10 00 f0 ac");
eq(hexs(L.F.ioBank(1)), "42 52 01 95");
eq(hexs(L.F.emuBank()), "42 45 52 d9");
eq(hexs(L.F.p13("I")), "50 49 00 99");
// same layout as p13live.py trace(): flags 0x87, x2 x3 = 0, y1, y2 = 1, 3-byte start/end with the bank
eq(hexs(L.F.trace(1, 0x6000, 0x7FFF, 32)), "54 87 00 00 20 01 01 e0 00 01 ff ff " + (0x54 + 0x87 + 0x20 + 1 + 1 + 0xe0 + 1 + 0xff + 0xff & 255).toString(16).padStart(2, "0"));
const zw = L.F.zwrite(0x10, new Uint8Array(4096).fill(7));
eq([zw.length, zw[2], zw[4], zw[zw.length - 1]], [4096 + 6, 16, 0x90, (0x5A + 0x57 + 16 + 0x90 + 7 * 4096) & 255]);
eq(hexs(L.ecuReq(0x00, 0x3C)), "20 05 00 3c 9f", "ECU request, as OBD1MON proto.read_request(0, 0x3C)");

// ------------------------------------------------------------------ runs
eq(JSON.parse(JSON.stringify(L.runs([5, 3, 4, 4, 10]))), [{a: 3, n: 3}, {a: 10, n: 1}], "runs: sorted, unique, no gap filling");
const big = L.runs(Array.from({length: 300}, (_, i) => 0x6000 + i));
eq(big.map(r => r.n), [128, 128, 44], "runs split at RUN_MAX");
eq(L.runs([]).length, 0);
eq(L.runs([0x39, 0x3B]), [{a: 0x39, n: 1}, {a: 0x3B, n: 1}], "a one-byte gap is not filled (0x3A must stay untouched)");

// ------------------------------------------------------------------ info string
eq(JSON.parse(JSON.stringify(L.parseInfo("fw=0.3.0 clk=150 bank=0 io=0 sum=00 auto=1 csum=003A ecu5v=4980mV bus=on ecu=run trace_drop=12"))),
  {fw: "0.3.0", clk: "150", bank: "0", io: "0", sum: "00", auto: "1", csum: "003A", ecu5v: "4980mV", bus: "on", ecu: "run", trace_drop: "12"});

// ------------------------------------------------------------------ fake device (the firmware rules from p13live/firmware/src/core/image.c)
function fakeDevice(rom, {auto = true, kind = "p13live", bus = "off"} = {}) {
  const dev = {mem: new Uint8Array(rom), auto, writes: [], bus};
  const sum = () => L.sum8(dev.mem);
  dev.ost = {
    io: {drain() {}},
    async version() { return [0x14, 0x09, 0x4F]; },
    async p13text(sub) {
      if (kind !== "p13live") throw new L.LiveError("nak", "nak");
      if (sub === "V") return "P13Live 0.3.0";
      return `fw=0.3.0 bank=0 io=0 sum=${sum().toString(16).padStart(2, "0")} auto=${dev.auto ? 1 : 0} csum=003A bus=${dev.bus}`;
    },
    async emuBank() { return 0; },
    async ioBank() {},
    async readRom() { return new Uint8Array(dev.mem); },
    async writeRom(buf) { dev.mem.set(buf); dev.writes.push(["ZW", 0, buf.length]); },
    async write(a, data) {
      const before = sum();
      dev.mem.set(data, a);
      dev.writes.push(["W", a, data.length]);
      if (kind === "p13live" && dev.auto && before === 0 && !(0x3A >= a && 0x3A < a + data.length))
        dev.mem[0x3A] = (dev.mem[0x3A] - sum() + 256) & 255;
    },
  };
  return dev;
}

function firstRom() {
  if (!fs.existsSync(romDir)) return null;
  for (const f of fs.readdirSync(romDir).sort()) {
    if (!/\.bin$/i.test(f)) continue;
    const b = new Uint8Array(fs.readFileSync(path.join(romDir, f)));
    if (b.length === 0x8000 && E.SIG.every(([a, s]) => s.every((v, i) => b[a + i] === v))) return {name: f, b};
  }
  return null;
}

(async () => {
  const rom = firstRom();
  if (!rom) throw new Error("нужен хотя бы один ROM P13 в " + romDir);
  const base = L.target(rom.b, true);   // sum 0
  ok(L.sum8(base) === 0, "target() fixes the sum through 0x3A");
  const mask = L.dataMask(E.CATALOG);
  const dataAddr = 0x60AA + 25, codeAddr = 0x0100;
  ok(mask[dataAddr] === 1 && mask[codeAddr] === 0, "data mask: fuel map is data, 0x0100 is code");

  // --- P13Live, ignition on: data goes, code is held, firmware keeps the sum
  {
    const dev = fakeDevice(base, {bus: "on"});
    const s = new L.Session(dev.ost, E.CATALOG); await s.open(); await s.pull();
    eq([s.kind, s.bus(), s.auto], ["p13live", "on", true]);
    const cur = new Uint8Array(base); cur[dataAddr] ^= 0x11; cur[dataAddr + 1] ^= 0x22; cur[codeAddr] ^= 0x01;
    const sent = await s.sync(cur, true, {allowCode: s.bus() === "off"});
    eq(JSON.parse(JSON.stringify(sent)), {data: 2, code: 0, comp: 0, held: 1});
    eq(dev.writes.map(w => w.slice(0, 2)), [["W", dataAddr]], "one W frame for two neighbouring bytes, nothing to 0x3A");
    eq(L.sum8(dev.mem), 0, "firmware compensated");
    eq(arr(dev.mem), arr(s.dev), "mirror equals device (with firmware compensation)");
    ok(await s.verify(), "verify: device sum equals mirror sum");
    // ignition off: the held byte goes
    dev.bus = "off"; await s.status(); dev.writes.length = 0;
    const sent2 = await s.sync(cur, true, {allowCode: s.bus() === "off"});
    eq([sent2.code, sent2.held, dev.writes.length], [1, 0, 1]);
    eq(arr(dev.mem), arr(L.target(cur, true)), "device holds the editor image with the sum fixed");
    eq((await s.sync(cur, true)).data, 0, "nothing left to send");
  }

  // --- plain Ostrich: the editor writes the compensator itself, last, and for the bytes the device really holds
  {
    const dev = fakeDevice(base, {kind: "ostrich"});
    const s = new L.Session(dev.ost, E.CATALOG); await s.open(); await s.pull();
    eq([s.kind, s.bus()], ["ostrich", "?"]);
    const cur = new Uint8Array(base); cur[dataAddr] ^= 0x40; cur[codeAddr] ^= 0x02;
    const sent = await s.sync(cur, true, {allowCode: false});
    eq([sent.data, sent.held, sent.comp], [1, 1, 1]);
    eq(dev.writes.map(w => w[1]), [dataAddr, 0x3A], "data first, compensator last");
    eq(L.sum8(dev.mem), 0, "sum 0 although the code byte is held");
    const sent2 = await s.sync(cur, true, {allowCode: true});
    eq([sent2.code, sent2.comp], [1, 1]);
    eq(arr(dev.mem), arr(L.target(cur, true)));
  }

  // --- checksum fix off: the image sum stays what the editor has, the device byte 0x3A is the editor byte
  {
    const raw = new Uint8Array(base); raw[0x3A] ^= 0x5A;    // sum != 0 (checksum check disabled in such images)
    const dev = fakeDevice(raw);
    const s = new L.Session(dev.ost, E.CATALOG); await s.open(); await s.pull();
    const cur = new Uint8Array(raw); cur[dataAddr] ^= 1;
    const sent = await s.sync(cur, false);
    eq([sent.data, sent.comp], [1, 0]);
    eq(arr(dev.mem), arr(cur), "device equals the editor byte for byte, no compensation");
  }

  // --- auto compensator off on P13Live behaves like Ostrich
  {
    const dev = fakeDevice(base, {auto: false});
    const s = new L.Session(dev.ost, E.CATALOG); await s.open(); await s.pull();
    const cur = new Uint8Array(base); cur[dataAddr] ^= 4;
    const sent = await s.sync(cur, true);
    eq([sent.data, sent.comp, L.sum8(dev.mem)], [1, 1, 0]);
  }

  // --- 200 random edits with undo-like reverts keep device == target
  {
    const dev = fakeDevice(base);
    const s = new L.Session(dev.ost, E.CATALOG); await s.open(); await s.pull();
    const cur = new Uint8Array(base);
    let seed = 12345; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const dataAddrs = []; for (let i = 0; i < 0x8000; i++) if (mask[i] && i !== 0x3A) dataAddrs.push(i);
    for (let k = 0; k < 200; k++) {
      const a = dataAddrs[rnd(dataAddrs.length)];
      cur[a] = rnd(256);
      if (k % 7 === 0) cur.set(base.subarray(0x6000, 0x6400), 0x6000);   // a revert of a whole area
      await s.sync(cur, true);
      assert.deepEqual(arr(dev.mem), arr(L.target(cur, true)));
    }
    checks++;
  }

  // --- tablesAt names the tables of differing bytes
  {
    const hit = L.tablesAt(E.CATALOG, [dataAddr, dataAddr + 1, codeAddr]);
    eq([...hit.entries()], [["60AA", 2]]);
  }

  // ------------------------------------------------------------------ Bytes + Ost against a scripted peer
  function scripted(replyFor) {
    const io = new L.Bytes(async b => { const r = replyFor(Array.from(b)); if (r) setTimeout(() => io.feed(r), 5); });
    return io;
  }
  {
    // P reply of length 0x3F (63 characters) is a string, not «?»
    const text = "x".repeat(63);
    const io = scripted(b => b[0] === 0x50 ? [63, ...Buffer.from(text), L.sum8([63, ...Buffer.from(text)])] : null);
    eq(await new L.Ost(io).p13text("I"), text);
    // a real «?»
    const io2 = scripted(b => b[0] === 0x50 ? [0x3F] : null);
    await assert.rejects(new L.Ost(io2).p13text("V"), e => e.code === "nak"); checks++;
    // silent device
    const io3 = scripted(() => null);
    await assert.rejects(new L.Ost(io3).p13text("V", 100), e => e.code === "timeout"); checks++;
    // bad checksum
    const io4 = scripted(b => b[0] === 0x50 ? [2, 0x41, 0x42, 0] : null);
    await assert.rejects(new L.Ost(io4).p13text("V"), e => e.code === "sum"); checks++;
  }
  {
    // trace: full packet then «O»
    const pkt = [0xE0, 0xAA, 0xE0, 0xAB];
    const io = scripted(b => b[0] === 0x54 ? [0x4F, ...pkt, 0x4F] : null);
    eq(await new L.Ost(io).trace(0, 0x6000, 0x7FFF, 2, 200), [0x60AA, 0x60AB]);
    // trace: nothing read -> stop byte -> «O»
    let stopped = 0;
    const io2 = scripted(b => b[0] === 0x54 ? [0x4F] : b[0] === 0 ? (stopped++, [0x4F]) : null);
    eq(await new L.Ost(io2).trace(0, 0x6000, 0x7FFF, 2, 60), []);
    eq(stopped, 1);
    // trace: packet completes while the stop byte is on its way -> packet, «O», then «?» for the stop byte
    let sent = 0;
    const io3 = new L.Bytes(async b => {
      if (b[0] === 0x54) { setTimeout(() => io3.feed([0x4F, 0xE0]), 2); }       // ack and half a packet before the timeout
      else if (b[0] === 0) { setTimeout(() => io3.feed([0xAA, 0xE0, 0xAB, 0x4F, 0x3F]), 2); sent++; }
    });
    const o3 = new L.Ost(io3);
    eq(await o3.trace(0, 0x6000, 0x7FFF, 2, 60), [0x60AA, 0x60AB], "late packet is kept");
    eq(io3.buf.length, 0, "stray «?» drained");
    // the next command works
    const v = o3.run(async io => { await io.write(Uint8Array.of(1)); return 1; });
    eq(await v, 1);
  }
  {
    // ECU port: reply with and without echo; wrong sum; wrong length
    const data = Array.from({length: 0x3C}, (_, i) => (i * 7) & 255);
    const reply = [0x00, 0x3F, ...data]; reply.push((-L.sum8(reply)) & 255);
    const ioA = scripted(b => b[0] === 0x20 ? reply : null);
    eq(arr(await L.ecuRead(ioA, 0, 0x3C)), data);
    const ioB = scripted(b => b[0] === 0x20 ? [...b, ...reply] : null);
    eq(arr(await L.ecuRead(ioB, 0, 0x3C, {echo: true})), data);
    const bad = reply.slice(); bad[5] ^= 1;
    const ioC = scripted(b => b[0] === 0x20 ? bad : null);
    await assert.rejects(L.ecuRead(ioC, 0, 0x3C), e => e.code === "sum"); checks++;
    const ioD = scripted(b => b[0] === 0x20 ? [0x00, 0x10] : null);
    await assert.rejects(L.ecuRead(ioD, 0, 0x3C), e => e.code === "proto"); checks++;
    const ioE = scripted(() => null);
    await assert.rejects(L.ecuRead(ioE, 0, 0x3C, {ms: 50}), e => e.code === "timeout"); checks++;
  }

  // ------------------------------------------------------------------ mailbox decoder
  {
    const items = [[0x3C1, 0x00], [0x3C0, 0x01], [0x075, 0x12]];
    const m = L.mboxDecoder(items, 0x5A00, 0x5B00);
    let cyc = 0;
    // pairs; a lone value (lost index) and an index without its value are dropped; item 0 after item 1 closes a cycle.
    // The high byte of a word waits for its low byte: the frame never holds a new high byte with an old low one.
    m.feed([0x5A00, 0x5B09], 4);
    eq([m.frame[0], m.have.size, m.pairs], [0, 0, 1], "high byte alone is not shown");
    m.feed([0x5A01, 0x5B28, 0x5B77, 0x5A02, 0x5A00, 0x5B0A, 0x60AA], 5, () => cyc++);
    eq([m.frame[0], m.frame[1], m.frame[0x12], [...m.have].sort(), m.pairs, m.cycles, cyc, m.t], [0x09, 0x28, 0, [0, 1], 3, 1, 1, 5]);
    m.feed([0x5A01, 0x5B30], 6);
    eq([m.frame[0], m.frame[1]], [0x0A, 0x30]);
    // low byte lost: the high byte of that cycle is dropped, the word keeps its last value
    m.feed([0x5A00, 0x5B0C, 0x5A02, 0x5B01, 0x5A00, 0x5B0B, 0x5A01, 0x5B00], 6);
    eq([m.frame[0], m.frame[1], m.frame[0x12]], [0x0B, 0x00, 1]);
    m.feed([0x5A02, 0x5BFF], 7);
    eq([m.frame[0x12], m.have.size, m.t], [0xFF, 3, 7]);
    m.feed([0x5A03, 0x5B01], 8);          // an index beyond the list is not an item
    eq(m.pairs, 9);
    // CSV: parameters the mailbox does not carry are empty, the rest as from the port
    const d = new Uint8Array(0x3C); d[0] = 0x09; d[1] = 0x28; d[2] = 50;
    const head = L.csvHeader().split(","), row = L.csvRow(0, d, new Set([0, 1])).split(",");
    eq([row[head.indexOf("vss")], row[head.indexOf("rpm")]], ["", String(+(1875000 / 0x0928).toFixed(0))]);
  }

  // ------------------------------------------------------------------ mailbox: 16-bit values from two loop passes
  // The high byte is sampled about 6 ms before the low one. A steady value at a multiple of 256 gives torn pairs
  // (wrong by 256); the decoder must repair them all and must never spoil a pair that was right.
  {
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const word = v => Math.max(0, Math.min(65535, Math.floor(v)));
    const run = V => {
      const m = L.mboxDecoder([[0x3C1, 0x00], [0x3C0, 0x01]], 0x5A00, 0x5B00); let torn = 0, left = 0, added = 0;
      for (let t = 0; t < 300e3; t += 115 * (0.9 + 0.2 * rnd())) {
        const H = word(V(t)) >> 8, W = word(V(t + 6 * (0.7 + 0.6 * rnd()))), raw = H << 8 | W & 255;
        m.feed([0x5A00, 0x5B00 + H, 0x5A01, 0x5B00 + (W & 255)], t);
        const got = m.frame[0] << 8 | m.frame[1];
        if (raw !== W) torn++; if (got !== W) { if (raw === W) added++; else left++; }
      }
      return {torn, left, added};
    };
    const jit = (c, a, p) => t => c + a * Math.sin(t / p) + a * 0.5 * Math.sin(t / (p * 0.37) + 1);
    const steady = {"idle at 0x0A00 ±6": jit(0x0A00, 6, 40), "idle at 0x0A00 ±40, slow": jit(0x0A00, 40, 300), "3662 rpm at 0x0200 ±3": jit(0x200, 3, 25),
      "injection at 0x0300 ±10": jit(0x300, 10, 15), "slow sweep": t => 1728 + 1028 * Math.cos(t / 4000)};
    const fast = {"sweep in 0.4 s": t => 1691 + 1066 * Math.cos(t / 127), "gear steps": t => [2757, 900, 1400, 700, 2000, 625][Math.floor(t / 700) % 6] + 3 * Math.sin(t / 20),
      "blips from idle": t => { const x = t % 3000; return 2757 - (x < 200 ? 300 * x / 200 : x < 1200 ? 300 * (1 - (x - 200) / 1000) : 0) + 4 * Math.sin(t / 23); },
      "stall": t => (t % 5000) < 2500 ? 2757 + 5 * Math.sin(t / 30) : 65535};
    let tornSteady = 0;
    for (const [name, V] of Object.entries(steady)) { const r = run(V); tornSteady += r.torn; eq([r.left, r.added], [0, 0], `steady, ${name}: ${r.torn} torn pairs repaired`); }
    assert.ok(tornSteady > 300, "the scenarios do tear: " + tornSteady);
    for (const [name, V] of Object.entries(fast)) { const r = run(V); assert.equal(r.added, 0, `fast, ${name}: no right pair spoiled`); assert.ok(r.left <= r.torn, name); }
  }

  // ------------------------------------------------------------------ wideband: P W / P A (binary replies)
  {
    const io = scripted(b => b[0] === 0x50 && b[1] === 0x57 ? [4, 0x2E, 0x09, 0xBE, 0x05, L.sum8([4, 0x2E, 0x09, 0xBE, 0x05])] : null);
    const s = new L.Session(new L.Ost(io), E.CATALOG);
    eq(await s.wb(), {mv: 2350, afr: 14.7});
    const io2 = scripted(b => b[0] === 0x50 && b[1] === 0x57 ? [4, 0, 0, 0xFF, 0xFF, L.sum8([4, 0, 0, 0xFF, 0xFF])] : null);
    eq(await new L.Session(new L.Ost(io2), E.CATALOG).wb(), {mv: 0, afr: null}, "no reading yet");
    let setTo = null;
    const io3 = scripted(b => { if (b[0] !== 0x50 || b[1] !== 0x41) return null;
      if (b[2] === 4) { setTo = b.slice(3, 7); return [0, 0]; }
      const r = [4, ...(setTo || [0xE8, 0x03, 0xD0, 0x07])]; return [...r, L.sum8(r)]; });
    const s3 = new L.Session(new L.Ost(io3), E.CATALOG);
    eq(await s3.wbCal(), [10, 20]);
    eq(await s3.wbCal(7.35, 22.39), [7.35, 22.39]);
    eq(setTo, [0xDF, 0x02, 0xBF, 0x08], "735 and 2239, LSB first");
    const io4 = scripted(b => b[0] === 0x50 ? [0x3F] : null);   // firmware 0.3.0
    await assert.rejects(new L.Session(new L.Ost(io4), E.CATALOG).wb(), e => e.code === "nak"); checks++;
  }

  // ------------------------------------------------------------------ CSV
  {
    const d = new Uint8Array(0x3C); d[0] = 0x02; d[1] = 0x40; d[0x0C] = 8;
    const head = L.csvHeader().split(","), row = L.csvRow(1234.4, d).split(",");
    eq(head.length, row.length, "CSV row has every column");
    eq(row[0], "1234"); eq(row[head.indexOf("rpm")], String(+(1875000 / 0x240).toFixed(0))); eq(row[head.indexOf("vtec")], "1");
    eq(row[head.indexOf("ect")], "", "ECT 0 (sensor shorted) is an empty cell");
    eq(row[head.indexOf("afr")], "", "no wideband: empty");
    eq(L.csvRow(0, d, null, 14.7).split(",")[head.indexOf("afr")], "14.70");
  }

  // ------------------------------------------------------------------ ECU conversions vs OBD1MON
  const obd = path.join(__dirname, "..", "..", "..", "OBD1MON", "tools");
  if (fs.existsSync(path.join(obd, "obd1mon", "params.py"))) {
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 255;
    const frames = Array.from({length: 500}, (_, k) => Array.from({length: 0x3C}, (_, i) => k < 4 ? [0, 255, 1, 254][k] : rnd()));
    const py = `
import json, sys
sys.path.insert(0, ${JSON.stringify(obd)})
from obd1mon.params import decode_live
out = []
for fr in json.load(sys.stdin):
    out.append({v.key: v.value for v in decode_live(dict(enumerate(fr)))})
print(json.dumps(out))`;
    const res = JSON.parse(execFileSync("python3", ["-I", "-c", py], {input: JSON.stringify(frames)}).toString());
    const map = {rpm: "rpm", map: "map", tps: "tps", ect: "ect", iat: "iat", ign: "ign_adv", knock: "ign_corr", inj: "inj",
      o2: "o2", o2trim: "o2_trim", vss: "vss", vbat: "vbat", baro: "baro", eld: "eld"};
    for (let k = 0; k < frames.length; k++) {
      const v = L.decodeEcu(Uint8Array.from(frames[k]));
      for (const [js, pk] of Object.entries(map)) {
        const a = v[js], b = res[k][pk];
        if (b === null || b === undefined) assert.equal(a, null, `${js} frame ${k}`);
        else assert.ok(Math.abs(a - b) < 1e-9, `${js} frame ${k}: ${a} vs ${b}`);
      }
      assert.equal(v.iacv, frames[k][0x28]);
    }
    checks++;
    console.log(`OBD1MON: 500 frames, ${Object.keys(map).length} conversions match`);
  } else console.log("OBD1MON not found — conversion cross-check skipped");

  console.log(`live-proto: ${checks} checks passed (ROM ${rom.name})`);
})().catch(e => { console.error(e); process.exit(1); });
