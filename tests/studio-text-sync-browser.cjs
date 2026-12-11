/* Real browser acceptance for a newly rebuilt CIT/PDFium text bundle.
 * Runs against staged local repo files, not an older remote Pages deployment.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const PDF = require('../pdf-lib.min.js');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const large = process.argv.includes('--large');
const out = path.join(root, 'test-results', large ? 'cit-large' : 'cit-original');
fs.mkdirSync(out, { recursive: true });
const mime = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.json': 'application/json'
};

async function fixture() {
  const doc = await PDF.PDFDocument.create();
  const p = doc.addPage(large ? [2384, 3370] : [600, 780]);
  const f = await doc.embedFont(PDF.StandardFonts.Helvetica);
  p.drawText('CIT ORIGINAL LINE', { x: 80, y: 650, size: 13, font: f });
  p.drawText('SECOND CAD LINE', { x: 80, y: 590, size: 13, font: f });
  p.drawLine({ start: { x: 65, y: 625 }, end: { x: 460, y: 625 },
    thickness: 0.5, color: PDF.rgb(0, 0, 0) });
  for(let i=2;i<=4;i++){
    const next=doc.addPage([600,780]);
    next.drawText('THUMBNAIL PAGE '+i,{x:80,y:650,size:16,font:f});
    next.drawText('OTHER PAGE CONTENT '+i,{x:80,y:590,size:12,font:f});
    if (large && i === 3) {
      const side = 3300;
      // Deterministic high-entropy RGB data keeps the exported PDF large too.
      const rgb = new Uint8Array(side * side * 3);
      let seed = 0x12345678;
      for (let i = 0; i < rgb.length; i++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        rgb[i] = seed;
      }
      const image = doc.context.stream(rgb, {
        Type:'XObject', Subtype:'Image', Width:side, Height:side,
        ColorSpace:'DeviceRGB', BitsPerComponent:8
      });
      const name = next.node.newXObject('RegressionImage', doc.context.register(image));
      next.pushOperators(PDF.pushGraphicsState(), PDF.translate(80, 130),
        PDF.scale(400, 400), PDF.drawObject(name), PDF.popGraphicsState());
    }
  }
  const file = path.join(out, 'source.pdf');
  fs.writeFileSync(file, await doc.save());
  return file;
}

function server() {
  return http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const relative = pathname.replace(/^\/PDF-Editor1(?=\/)/, '');
    const target = path.resolve(root, '.' + (relative.endsWith('/') ? relative + 'index.html' : relative));
    if (!target.startsWith(root + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    fs.readFile(target, (error, contents) => {
      response.writeHead(error ? 404 : 200,
        { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream',
          'Cache-Control': 'no-store' });
      response.end(error ? 'Not found' : contents);
    });
  });
}

async function main() {
  const localServer = server();
  await new Promise(resolve => localServer.listen(0, '127.0.0.1', resolve));
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({
      headless: true, ...(process.env.PDF_EDITOR_CHROMIUM ? {executablePath:process.env.PDF_EDITOR_CHROMIUM} : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 920 }, acceptDownloads: true
    });
    page.on('crash', () => errors.push('Chromium renderer crashed'));
    if (large) await page.addInitScript(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        if (this.size > 96 * 1024 * 1024) window.oversizePdfReads = (window.oversizePdfReads || 0) + 1;
        return read.call(this);
      };
    });
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => {
      if (r.status() >= 400 && /\.(?:js|wasm|css)(?:\?|$)/.test(r.url()))
        errors.push('HTTP ' + r.status() + ' ' + r.url());
    });
    const base = 'http://127.0.0.1:' + localServer.address().port +
      '/PDF-Editor1';
    await page.goto(base + '/text-editor.html', { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/PDF-Editor1\/studio\/edit-pdf-text\.html/);
    for (const selector of ['#file-input', '#fFamily', '#fSize', '#fLine',
      '#fPara', '#save', '#inspector', '#hvd-brandbar'])
      assert.equal(await page.locator(selector).count(), 1, selector);
    assert.match(await page.title(), /Chỉnh sửa.*PDF/);
    let oversized;
    if (large) {
      oversized = path.join(out, 'overflow.pdf');
      fs.closeSync(fs.openSync(oversized, 'w'));
      fs.truncateSync(oversized, 97 * 1024 * 1024);
      await page.locator('#file-input').setInputFiles(oversized);
      await page.getByText(/Tệp vượt giới hạn chỉnh sửa an toàn/).waitFor();
      assert.equal(await page.evaluate(() => window.oversizePdfReads ?? 0), 0);
      assert.equal(await page.locator('#text-editor-app').isVisible(), false);
      await page.keyboard.press('Escape');
      const dismiss = page.locator('#alert-ok');
      if (await dismiss.isVisible()) await dismiss.click();
    }
    await page.locator('#file-input').setInputFiles(await fixture());
    await page.waitForFunction(() => {
      const app = document.getElementById('text-editor-app');
      return app && !app.hidden &&
        document.querySelectorAll('#overlay .para-box:not(.block-box)').length >= 2;
    }, null, { timeout: 120000 });
    await page.screenshot({ path: path.join(out, '01-loaded.png'), fullPage: true });
    // Test the native left page rail, independent navigation, lazy previews,
    // and document-specific page counts without touching the right inspector.
    await page.waitForFunction(() =>
      document.querySelectorAll('#hvd-pages-list .hvd-page-thumb').length === 4 &&
      typeof window.__HVD_CIT_TEXT_API?.navigateToPage === 'function' &&
      window.__HVD_PDF_THUMBNAILS?.render
    ,null,{timeout:15000});
    if (large) {
      assert.equal(await page.locator('#hvd-pages-list img').count(), 0);
      assert.equal(await page.evaluate(() => window.__HVD_PDF_THUMBNAILS.render(0)), null);
    } else {
      await page.waitForFunction(() =>
        document.querySelector('#hvd-pages-list .hvd-page-thumb:first-child img')?.src.startsWith('data:image/')
      ,null,{timeout:25000});
    }
    assert.equal(await page.locator('#hvd-pages-rail').isVisible(),true);
    await page.locator('#hvd-pages-list .hvd-page-thumb').nth(2).click();
    await page.waitForFunction(() =>
      window.__HVD_CIT_TEXT_API?.getPageIndex?.() === 2 &&
      document.getElementById('pageLabel')?.textContent?.includes('3 / 4')
    ,null,{timeout:30000});
    // The native PDFium glyphs live in #page canvas, not inside the transparent
    // editable hit boxes, so do not treat para-box.textContent as a text layer.
    await page.waitForFunction(() =>
      document.querySelectorAll('#overlay .para-box:not(.block-box)').length >= 2 &&
      document.getElementById('page')?.width > 100
    ,null,{timeout:15000});
    assert.equal(await page.locator('#hvd-pages-list .hvd-current').count(),1);
    await page.locator('#hvd-pages-jump-input').fill('1');
    await page.locator('#hvd-pages-jump-form').evaluate(form => form.requestSubmit());
    await page.waitForFunction(() =>
      window.__HVD_CIT_TEXT_API?.getPageIndex?.() === 0
    ,null,{timeout:20000});
    if (large) {
      // Zoom an A0-sized page, then verify backing pixels stay bounded while
      // page geometry in CSS still changes with zoom.
      const raster = () => page.locator('#page').evaluate(canvas => ({
        pixels:canvas.width * canvas.height, cssWidth:parseFloat(canvas.style.width)
      }));
      const start = await raster();
      for (let i = 0; i < 16; i++) await page.locator('#zoomIn').dispatchEvent('click');
      await page.waitForFunction(() => parseFloat(document.getElementById('page').style.width) > 8000);
      const zoomed = await raster();
      assert.ok(zoomed.cssWidth > start.cssWidth * 2);
      assert.ok(zoomed.pixels <= 4000000, JSON.stringify(zoomed));
      await page.locator('#zoomFit').dispatchEvent('click');
      await page.waitForFunction(() => parseFloat(document.getElementById('page').style.width) < 1500);
      await page.locator('#file').setInputFiles(oversized);
      await page.locator('#toast').filter({hasText:'Tệp vượt giới hạn chỉnh sửa an toàn'}).waitFor();
      assert.equal(await page.evaluate(() => window.oversizePdfReads ?? 0), 0);
      assert.equal(await page.evaluate(() => window.__HVD_CIT_TEXT_API.getPageCount()), 4);
      fs.unlinkSync(oversized);
    }
    await page.locator('#hvd-pages-toggle').click();
    assert.equal(await page.locator('#hvd-pages-rail').isVisible(),false);
    await page.locator('#hvd-pages-toggle').click();
    assert.equal(await page.locator('#hvd-pages-rail').isVisible(),true);
    await page.screenshot({ path:path.join(out,'01b-page-navigator.png'),fullPage:true });
    await page.locator('#overlay .para-box:not(.block-box)').first()
      .dispatchEvent('mousedown');
    const editor = page.locator('#overlay .editor [contenteditable=true]');
    await editor.waitFor({ timeout: 30000 });
    assert.match(await editor.innerText(), /CIT ORIGINAL LINE/);
    // Click a real PDF paragraph: the native inspector must identify the
    // font in its original PDF run; no default Times New Roman substitution.
    await page.waitForFunction(() =>
      !!window.__HVD_CIT_TEXT_API?.getFontInfo?.() &&
      !document.getElementById('hvd-original-font-info')?.hidden
    , null, {timeout:10000});
    const nativeFont = await page.evaluate(() =>
      window.__HVD_CIT_TEXT_API.getFontInfo()
    );
    console.log('ORIGINAL PDF FONT', JSON.stringify(nativeFont));
    assert.ok(typeof nativeFont.rawFamily === 'string' && nativeFont.rawFamily.length > 2,
      'PDFium must identify original font (may be a PDF-resolved alias, not Helvetica)');
    assert.ok(['embedded','local','loading','unavailable'].includes(nativeFont.source));
    assert.ok(nativeFont.runIndex >= 0 && nativeFont.size >= 10);
    const displayed = await page.locator('#hvd-original-font-info .hvd-original-font-name').innerText();
    assert.equal(displayed, nativeFont.displayFamily);
    assert.equal(await page.locator('#fFamily').inputValue(), nativeFont.rawFamily,
      'Inspector must keep the original PDF run font before editing');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.insertText('CIT NATIVE EDITED');
    const apply = page.locator('#hvd-apply-now');
    await apply.waitFor({ state: 'visible' });
    await apply.click();
    await page.waitForFunction(() =>
      document.querySelector('#overlay .editor') === null &&
      window.__HVD_TEXT_LAST_RESULT?.committed === true
    , null, { timeout: 30000 });
    const confirmed = await page.evaluate(() => window.__HVD_TEXT_LAST_RESULT);
    assert.equal(confirmed.confirmed, true,
      'Source-level CIT session must explicitly confirm native commit');
    if (large) {
      const downloading = page.waitForEvent('download', {timeout:60000});
      await page.locator('#save').click();
      const exported = path.join(out, 'cit-edited.pdf');
      await (await downloading).saveAs(exported);
      assert.ok(fs.statSync(exported).size >= 24 * 1024 * 1024,
        'Fixture must exercise large buffers in both the open and export paths');
      assert.deepEqual(errors, []);
      console.log('PASS: 31 MiB PDF opened, navigated, zoomed, edited and exported; 97 MiB refused before reading.');
      return;
    }
    // Native footer navigation must preserve a draft during IME composition.
    const reopen = async () => {
      await page.locator('#overlay .para-box:not(.block-box)').first().dispatchEvent('mousedown');
      await editor.waitFor({state:'visible'});
    };
    await reopen();
    await editor.dispatchEvent('compositionstart');
    const draft = await editor.innerText();
    await editor.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
    assert.equal(await editor.innerText(),draft,'IME Enter must not insert a line break');
    await page.locator('#next').click();
    assert.equal(await page.evaluate(() => window.__HVD_CIT_TEXT_API.getPageIndex()),0);
    assert.equal(await editor.count(),1,'IME draft must survive native page navigation');
    await editor.dispatchEvent('compositionend');
    await page.locator('#hvd-cancel-now').click();
    await editor.waitFor({state:'detached'});

    // A change smaller than one point must survive native serialization.
    await reopen();
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.locator('#fSize').fill('13.2');
    await page.locator('#fSize').dispatchEvent('change');
    await apply.click();
    await editor.waitFor({state:'detached'});
    const fractional = await page.evaluate(() => window.__HVD_CIT_TEXT_API.getFontInfo());
    assert.ok(Math.abs(fractional.size-13.2)<0.01,JSON.stringify(fractional));
    assert.equal(await page.locator('#fSize').inputValue(),'13.2');

    // Clearing text deletes actual PDF content; Undo and Redo must restore it.
    await reopen();
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await apply.click();
    await editor.waitFor({state:'detached'});
    const exportTo = async name => {
      const pending = page.waitForEvent('download',{timeout:30000});
      await page.locator('#save').click();
      const dest = path.join(out,name);
      await (await pending).saveAs(dest);
      return dest;
    };
    const PDFJS=require('../pdf.min.js');
    PDFJS.GlobalWorkerOptions.workerSrc=path.join(root,'pdf.worker.min.js');
    const readText=async file => {
      const doc=await PDFJS.getDocument({data:new Uint8Array(fs.readFileSync(file)),verbosity:0}).promise;
      try {return (await (await doc.getPage(1)).getTextContent()).items.map(i=>i.str).join(' ').replace(/\s+/g,' ');}
      finally {await doc.destroy();}
    };
    const deletedText=await readText(await exportTo('deleted.pdf'));
    assert.ok(!deletedText.includes('CIT NATIVE EDITED'),deletedText);
    assert.ok(deletedText.includes('SECOND CAD LINE'),deletedText);
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForFunction(() => document.querySelectorAll('#overlay .para-box:not(.block-box)').length>=2);
    const undoText=await readText(await exportTo('undo.pdf'));
    assert.ok(undoText.includes('CIT NATIVE EDITED'),undoText);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.ok(!(await readText(await exportTo('redo.pdf'))).includes('CIT NATIVE EDITED'));
    await page.keyboard.press('ControlOrMeta+z');
    await page.screenshot({ path: path.join(out, '02-applied.png'), fullPage: true });
    const downloading = page.waitForEvent('download', { timeout: 120000 });
    await page.locator('#save').click();
    const download = await downloading;
    const pdf = path.join(out, 'cit-edited.pdf');
    await download.saveAs(pdf);
    const file = fs.readFileSync(pdf);
    assert.ok(file.length > 1000 && file.toString('ascii', 0, 5) === '%PDF-');
    assert.deepEqual(errors, [], 'No missing JS/WASM/CSS or uncaught JS errors');
    // A true PDF-content comparison follows independently in verify_pdf.py.
    console.log('PASS: CIT/PDFium Apply confirmed; PDF exported:', file.length);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => localServer.close(resolve));
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
