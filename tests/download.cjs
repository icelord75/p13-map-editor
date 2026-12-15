// Bytes of a file the page downloaded. A snap Chromium keeps downloads in its own /tmp, out of reach of
// download.path(); then the blob: URL is read inside the page (the editor revokes it only after 4 s).
"use strict";
const fs = require("node:fs");

async function downloaded(page, download) {
  try {
    return fs.readFileSync(await download.path());
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const bytes = await page.evaluate(async u => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer())), download.url());
    return Buffer.from(bytes);
  }
}

module.exports = {downloaded};
