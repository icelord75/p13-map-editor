// «Порт ЭБУ» button: datalog over the ECU diagnostic line without an emulator (a plain USB-UART adapter, as with HOPE).
// The page gets a fake Web Serial port that answers Honda packet 0x20 like an ECU.
// Run: node tests/ecu-port.cjs ../ROM
const testRomDir = process.argv[2] || require("node:path").resolve(__dirname, "../../ROM");
const path=require("node:path"),assert=require("node:assert/strict");
const {chromium}=require("playwright-core");

const FAKE_ECU = () => {
  // diagnostic table: 2001 rpm (period 937), 60 km/h, ECT byte 0x30
  const table = new Uint8Array(0x80); table[0]=0x03; table[1]=0xA9; table[2]=60; table[0x10]=0x30; table[0x12]=47; table[0x14]=25;
  window.__reqs = 0;
  class EcuPort {
    async open({baudRate}) {
      window.__opens = (window.__opens || 0) + 1;
      if (window.__busy) { await new Promise(r => setTimeout(r, 300)); throw new DOMException("Failed to open serial port.", "NetworkError"); }
      window.__baud = baudRate; let rx;
      this.readable = new ReadableStream({start: c => { rx = c; }});
      let buf = [];
      this.writable = new WritableStream({write: chunk => {
        buf.push(...chunk);
        while (buf.length >= 5) {
          const req = buf.splice(0, 5);
          if (req[0] !== 0x20 || (req.reduce((a, b) => a + b, 0) & 255)) continue;
          window.__reqs++;
          const data = [...table.subarray(req[2], req[2] + req[3])], body = [0x00, data.length + 3, ...data];
          body.push((-body.reduce((a, b) => a + b, 0)) & 255);
          setTimeout(() => { try { rx.enqueue(new Uint8Array(body)); } catch (e) {} }, 5);   // the port may be closed by then
        }
      }});
    }
    async close() { this.readable = this.writable = null; }
    getInfo() { return {usbVendorId: 0x067B, usbProductId: 0x2303}; }
  }
  const port = new EcuPort();
  Object.defineProperty(Navigator.prototype, "serial", {configurable: true, get: () => ({
    getPorts: async () => window.__granted ? [port] : [],
    requestPort: async () => { window.__granted = true; return port; },
  })});
};

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const p=await browser.newPage({locale:"ru-RU"}),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.addInitScript(FAKE_ECU);
  await p.goto(require("node:url").pathToFileURL(path.resolve(__dirname,"../index.html")).href);
  p.setDefaultTimeout(5000);
  await p.setInputFiles("#fileIn",path.join(testRomDir,"P13.bin"));
  await p.waitForFunction(()=>S.name==="P13.bin");
  assert(await p.locator("#liveBar").isHidden());

  // 1. one click: chooser, then data, without connecting an emulator
  await p.click("#ecuBtn");
  await p.waitForFunction(()=>LV.ecu.n>=3);
  assert.equal(await p.evaluate(()=>LV.state),"off");
  assert.equal(await p.evaluate(()=>window.__baud),9600);
  const bar=await p.locator("#liveBar").innerText();
  assert.match(bar,/Порт ЭБУ: стоп/);
  assert.doesNotMatch(bar,/Эмулятор не подключён/);
  assert.match(await p.locator("#ecuBtn").getAttribute("class"),/primary/);
  const d=await p.evaluate(()=>Array.from(LV.ecu.last.d.subarray(0,3)));
  assert.deepEqual(d,[0x03,0xA9,60]);
  await p.waitForFunction(()=>/2001/.test(document.querySelector("#lvVals").textContent));
  assert(await p.locator('#liveBar button[data-lv="rec"]').isVisible());

  // 2. the button stops; the bar stays for the baud rate and the echo option
  await p.click("#ecuBtn");
  await p.waitForFunction(()=>!LV.ecu.run);
  assert(await p.locator("#liveBar").isVisible());
  assert.doesNotMatch(await p.locator("#ecuBtn").getAttribute("class"),/primary/);
  await p.selectOption('#liveBar select[data-lv="baud"]',"9470");
  await p.click('#liveBar button[data-lv="ecu"]');   // the bar button starts it again, the granted port without a chooser
  await p.waitForFunction(()=>LV.ecu.n>=2&&LV.ecu.run);
  assert.equal(await p.evaluate(()=>window.__baud),9470);
  await p.click("#ecuBtn");
  await p.waitForFunction(()=>!LV.ecu.run);

  // 3. busy port (HOPE holds it): one open for a double click, a clear message, the chooser next time
  await p.evaluate(()=>{window.__busy=true;window.__opens=0;window.__asked=0;
    const s=navigator.serial,rq=s.requestPort;Object.defineProperty(Navigator.prototype,"serial",{configurable:true,get:()=>({getPorts:s.getPorts,requestPort:async()=>{window.__asked++;return rq()}})})});
  await p.click("#ecuBtn"); await p.click("#ecuBtn");
  await p.waitForFunction(()=>/закройте HOPE/.test(document.body.innerText));
  assert.equal(await p.evaluate(()=>window.__opens),1);
  assert.equal(await p.evaluate(()=>window.__asked),0);   // the remembered port was tried first
  await p.evaluate(()=>{window.__busy=false});
  await p.click("#ecuBtn");
  await p.waitForFunction(()=>LV.ecu.run&&LV.ecu.n>=2);
  assert.equal(await p.evaluate(()=>window.__asked),1);   // after a failure the chooser opens
  await p.click("#ecuBtn");
  await p.waitForFunction(()=>!LV.ecu.run);

  // 5. echo: off by default (the P13Live bridge strips it), the choice is remembered across reloads
  const echo='#liveBar input[data-lv="echo"]';
  assert.equal(await p.locator(echo).isChecked(),false);
  await p.check(echo);
  assert.equal(await p.evaluate(()=>[LV.ecu.echo,localStorage.getItem("p13-ecu-echo")].join()),"true,on");
  await p.reload();
  await p.waitForFunction(()=>typeof LV!=="undefined");
  assert.equal(await p.evaluate(()=>LV.ecu.echo),true);
  await p.evaluate(()=>{LV.ecuBar=true;renderLiveBar();});
  assert.equal(await p.locator(echo).isChecked(),true);
  await p.uncheck(echo);
  assert.equal(await p.evaluate(()=>localStorage.getItem("p13-ecu-echo")),"off");

  assert.deepEqual(errors,[]);
  console.log("ecu-port: datalog without emulator, stop, baud change and restart, busy port, echo remembered");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
