'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const PDFLib=require('../pdf-lib.min.js');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const large=process.argv.includes('--large');
const out=path.join(root,'test-results',large?'pages-large':'pages');
fs.mkdirSync(out,{recursive:true});
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.pdf':'application/pdf'};
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 const filepath=path.resolve(root,'.'+decodeURIComponent(url.pathname).replace(/^\/PDF-Editor1/,''));
 if(!filepath.startsWith(root+path.sep)){res.writeHead(403).end();return}
 fs.readFile(filepath,(err,body)=>{
  res.writeHead(err?404:200,{'Content-Type':types[path.extname(filepath)]||'application/octet-stream','Cache-Control':'no-cache'});
  res.end(err?'Not found':body);
 });
});
async function fixture(prefix,count){
 const doc=await PDFLib.PDFDocument.create();
 const font=await doc.embedFont(PDFLib.StandardFonts.Helvetica);
 for(let i=0;i<count;i++){
  const p=doc.addPage(i%2?[842,595]:[595,842]);
  p.drawText(prefix+' PAGE '+(i+1),{x:50,y:530,font,size:18});
  p.drawRectangle({x:60,y:260,width:320,height:120,borderWidth:1.5});
  p.drawLine({start:{x:50,y:650},end:{x:520,y:650},thickness:1});
 }
 return Buffer.from(await doc.save({useObjectStreams:false}));
}
async function verifyLarge(page,errors){
 const MiB=1024*1024,side=3300;
 const rgb=new Uint8Array(side*side*3);
 let seed=0x12345678;
 for(let i=0;i<rgb.length;i++){
  seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;rgb[i]=seed;
 }
 const doc=await PDFLib.PDFDocument.create();
 const image=doc.context.register(doc.context.stream(rgb,{
  Type:'XObject',Subtype:'Image',Width:side,Height:side,ColorSpace:'DeviceRGB',BitsPerComponent:8
 }));
 for(let i=0;i<3;i++){
  const p=doc.addPage([2384,3370]);
  const name=p.node.newXObject('SharedImage',image);
  p.pushOperators(PDFLib.pushGraphicsState(),PDFLib.translate(80,130),
   PDFLib.scale(1200,1200),PDFLib.drawObject(name),PDFLib.popGraphicsState());
  p.drawText('LARGE PLAN '+(i+1),{x:80,y:650,size:30});
 }
 const a=path.join(out,'Shared.pdf'),b=path.join(out,'Supplement.pdf');
 fs.writeFileSync(a,await doc.save());
 fs.writeFileSync(b,await fixture('SUPPLEMENT',1));
 await page.locator('#files').setInputFiles([a,b]);
 await page.waitForFunction(()=>document.querySelectorAll('#grid .pm-card').length===4);
 assert.match(await page.locator('#preview-empty').innerText(),/Đã tắt xem trước/);
 assert.equal(await page.locator('#grid img').count(),0);
 const downloadResult=async name=>{
  const pending=page.waitForEvent('download',{timeout:60000});
  await page.locator('#export').click();
  const link=page.locator('#download-retry:visible');
  await link.waitFor({timeout:60000});
  assert.match(await link.getAttribute('href'),/^blob:/);
  await link.click();
  const dest=path.join(out,name);
  await(await pending).saveAs(dest);
  return fs.readFileSync(dest);
 };
 const merged=await downloadResult('merged.pdf');
 assert.ok(merged.length>=30*MiB&&merged.length<=34*MiB,'Shared 31 MiB image stored once');
 const inspect=async(bytes,widths)=>{
  const parsed=await PDFLib.PDFDocument.load(bytes);
  assert.deepEqual(parsed.getPages().map(p=>p.getWidth()),widths);
  const images=parsed.context.enumerateIndirectObjects().filter(([,obj])=>
   obj instanceof PDFLib.PDFRawStream && obj.dict.get(PDFLib.PDFName.of('Subtype'))?.toString()==='/Image');
  assert.equal(images.length,1);
  assert.equal(images[0][1].getContentsSize(),rgb.length);
 };
 await inspect(merged,[2384,2384,2384,595]);
 await page.locator('#grid .pm-card').first().click();
 await page.locator('#toggle-split').click();
 const zip=await downloadResult('split.zip');
 assert.ok(zip.length>=60*MiB&&zip.length<=68*MiB,'ZIP retains both independent copies');
 const archive=await require('../jszip.min.js').loadAsync(zip,{checkCRC32:true});
 await inspect(await archive.file('phan_01.pdf').async('uint8array'),[2384]);
 await inspect(await archive.file('phan_02.pdf').async('uint8array'),[2384,2384,595]);

 await page.evaluate(()=>{
  const original=Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer=function(){
   if(this.size>65*1024*1024)window.oversizeReads=(window.oversizeReads||0)+1;
   return original.call(this);
  };
 });
 const extra=path.join(out,'extra.pdf');
 fs.closeSync(fs.openSync(extra,'w'));
 fs.truncateSync(extra,70*MiB);
 await page.locator('#files').setInputFiles(extra);
 await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Tổng dung lượng PDF vượt'));
 fs.unlinkSync(extra);
 assert.equal(await page.evaluate(()=>window.oversizeReads??0),0);
 assert.equal(await page.locator('#grid .pm-card').count(),4);
 assert.ok(await page.locator('#download-retry').isVisible(),'Previous download survives rejected add');
 assert.deepEqual(errors,[]);
 console.log('PASS: merged 31 MiB shared image once, exported 62 MiB ZIP, rejected oversized batch before reading');
}
async function run(){
 const live=process.env.PAGES_BASE_URL?.replace(/\/$/,'') || '';
 if(!live)await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=live || 'http://127.0.0.1:'+server.address().port+'/PDF-Editor1';
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PDF_EDITOR_CHROMIUM,args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true});
  const errors=[];
  page.on('crash',()=>errors.push('Chromium renderer crashed'));
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400&&/\.m?js/.test(r.url()))errors.push('HTTP '+r.status()+' '+r.url())});
  await page.goto(base+'/pages.html');
  await page.waitForFunction(()=>window.PDFLib?.PDFDocument && window.pdfjsLib?.getDocument);
  if(large){await verifyLarge(page,errors);return}
  const A=await fixture('ALPHA',3),B=await fixture('BRAVO',1);
  await page.locator('#files').setInputFiles([
   {name:'Alpha.pdf',mimeType:'application/pdf',buffer:A},
   {name:'Bravo.pdf',mimeType:'application/pdf',buffer:B},
  ]);
  await page.waitForFunction(()=>document.querySelectorAll('#grid .pm-card').length===4&&
   document.querySelector('#export').disabled===false,{timeout:45000});
  await page.waitForFunction(()=>document.querySelectorAll('#grid .pm-thumb img[src^="data:image"]').length>0,null,{timeout:40000});
  assert.equal(await page.locator('#summary').innerText(),'4 trang · 2 tệp PDF');
  await page.locator('#layout').selectOption('grid');
  assert.equal(await page.locator('#workspace').getAttribute('data-layout'),'grid');
  await page.locator('#layout').selectOption('rail');
  assert.equal(await page.locator('#workspace').getAttribute('data-layout'),'rail');
  await page.locator('#layout').selectOption('split');
  await page.locator('#jump').fill('4');
  await page.locator('#jump-btn').click();
  assert.match(await page.locator('#preview-info').innerText(),/Trang 4 \/ 4/);
  await page.locator('#range').fill('2-3');
  await page.locator('#range-apply').click();
  assert.match(await page.locator('#selection-info').innerText(),/2 trang/);
  await page.locator('#rotate-right').click();
  await page.locator('#undo').click();
  await page.locator('#redo').click();
  await page.locator('#duplicate').click();
  await page.waitForFunction(()=>document.querySelectorAll('#grid .pm-card').length===6);
  await page.locator('#grid .pm-card').first().click();
  await page.locator('#toggle-split').click();
  assert.match(await page.locator('#split-count').innerText(),/1 mốc/);
  await page.screenshot({path:path.join(out,'01-layout.png'),fullPage:true});
  await page.locator('#clear-splits').click();
  assert.equal(await page.locator('#apply').isVisible(),false,'No duplicate Apply step in Page Manager');
  const downloading=page.waitForEvent('download');
  await page.locator('#export').click();
  await page.locator('#download-retry:visible').waitFor({timeout:60000});
  await page.locator('#download-retry').click();
  await(await downloading).saveAs(path.join(out,'organized.pdf'));
  const bytes=fs.readFileSync(path.join(out,'organized.pdf'));
  const pdf=await PDFLib.PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(),6);
  const mode=await page.locator('#layout').inputValue();
  assert.equal(mode,'split');
  assert.deepEqual(errors,[]);
  await page.screenshot({path:path.join(out,'02-result.png'),fullPage:true});
  console.log('PASS: live page layout, thumbnail and direct export without duplicate Apply/Review');
  // Split point must produce a ZIP containing real independent PDFs.
  await page.locator('#grid .pm-card').first().click();
  await page.locator('#toggle-split').click();
  const getZip=page.waitForEvent('download');
  await page.locator('#export').click();
  await page.locator('#download-retry:visible').waitFor({timeout:60000});
  await page.locator('#download-retry').click();
  await(await getZip).saveAs(path.join(out,'split.zip'));
  const zipped=require('../jszip.min.js');
  const archive=await zipped.loadAsync(fs.readFileSync(path.join(out,'split.zip')));
  const names=Object.keys(archive.files).filter(name=>name.endsWith('.pdf'));
  assert.equal(names.length,2,'Expected two PDFs split after first page');
  const pageCounts=[];
  for(const name of names){
    const bytes=await archive.file(name).async('uint8array');
    const d=await PDFLib.PDFDocument.load(bytes);
    pageCounts.push(d.getPageCount());
  }
  assert.deepEqual(pageCounts,[1,5]);
  console.log('PASS: split marker exports a real ZIP with 1-page and 5-page vector PDFs');

  const signed=await PDFLib.PDFDocument.create();signed.addPage();
  signed.context.register(signed.context.obj({Type:'Sig',ByteRange:[0,22,33,45]}));
  const signedBytes=Buffer.from(await signed.save());
  await page.reload();
  await page.locator('#files').setInputFiles({name:'signed.pdf',mimeType:'application/pdf',buffer:signedBytes});
  await page.waitForFunction(()=>document.querySelectorAll('#grid .pm-card').length===1);
  assert.equal(await page.locator('#apply').isVisible(),false);
  assert.equal(await page.locator('#export').isEnabled(),true);
  const dl=page.waitForEvent('download');
  await page.locator('#export').click();
  await page.locator('#download-retry:visible').waitFor({timeout:60000});
  await page.locator('#download-retry').click();
  await(await dl).saveAs(path.join(out,'signed.pdf'));
  assert.deepEqual(fs.readFileSync(path.join(out,'signed.pdf')),signedBytes);
  assert.deepEqual(errors,[]);
  console.log('PASS: digitally signed original opens read-only and downloads byte-for-byte');
  // Integrated page manager must fully occupy the visible viewport, without a white masking layer.
  await page.goto(base+'/index.html#workspace=pages');
  await page.locator('#unified-ws').waitFor({state:'visible'});
  await page.waitForFunction(()=>location.hash==='#workspace=pages');
  assert.equal(await page.locator('#unified-ws .unified-toolbar').isVisible(),false,'No duplicate navigation strip');
  assert.equal(await page.locator('#unified-ws .unified-note').isVisible(),false,'No redundant notice');
  const frame=page.frameLocator('#unified-frame');
  await frame.locator('#empty').waitFor({state:'visible'});
  const geometry=await page.evaluate(()=>{
   const frame=document.querySelector('#unified-frame'),outer=document.querySelector('.unified-framebox');
   return {viewport:innerHeight,frame:frame.getBoundingClientRect().toJSON(),outer:outer.getBoundingClientRect().toJSON()};
  });
  assert.ok(geometry.frame.height>geometry.viewport*.68&&geometry.frame.width>1000,'Viewer must fill page, not become a short white rectangle: '+JSON.stringify(geometry));
  const empty=await frame.locator('#empty').boundingBox();
  assert.ok(empty&&empty.width>260&&empty.height>120,'Upload prompt must be visible, not covered');
  await frame.locator('#files').setInputFiles({name:'Alpha.pdf',mimeType:'application/pdf',buffer:A});
  await frame.locator('#grid .pm-card').first().waitFor({state:'visible',timeout:45000});
  await frame.locator('#grid .pm-thumb img[src^="data:image"]').first().waitFor({state:'visible',timeout:45000});
  const visibility=await frame.locator('#grid .pm-card').first().evaluate(card=>{
    const el=card.querySelector('img')||card;
    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    const front=document.elementFromPoint(x,y);
    return {x,y,visible:!!front,covered:!card.contains(front)&&front!==card,front:front?.id||front?.className||front?.tagName};
  });
  assert.equal(visibility.covered,false,'No white overlay above PDF page thumbnails: '+JSON.stringify(visibility));
  await page.screenshot({path:path.join(out,'03-integrated-visible.png'),fullPage:true});
  console.log('PASS: unified PDF Editor page manager: no duplicate nav, canvas and uploads unobscured');

 }finally{
  if(browser)await browser.close();
  if(!live)await new Promise(resolve=>server.close(resolve));
 }
}
run().catch(e=>{console.error(e.stack);process.exitCode=1});
