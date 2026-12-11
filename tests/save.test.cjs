// Run with: node --test tests/save.test.cjs (no package install required).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PDFLib = require('../pdf-lib.min.js');

async function setup({ mode = 'picker', name = 'Bản vẽ', sourcePages = 3, selected = false } = {}) {
    const source = await PDFLib.PDFDocument.create();
    for (let i = 0; i < sourcePages; i++) source.addPage([300 + i * 10, 400]);
    const bytes = await source.save();
    const nodes = new Map();
    const events = [];
    const alerts = [];
    const downloads = [];
    const timers = [];
    const getNode = id => {
        if (!nodes.has(id)) {
            const classes = new Set(['active']);
            nodes.set(id, { value: '', textContent: '', disabled: false, style: {},
                setAttribute() {}, removeAttribute() {}, insertAdjacentElement() {},
                classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) } });
        }
        return nodes.get(id);
    };
    getNode('po-save-mode').value = mode;
    getNode('po-save-filename').value = name;
    const file = { name: 'input.pdf', async arrayBuffer() { events.push('read-source'); return bytes.slice().buffer; } };
    const window = { PDFLib };
    const context = { window, console, Blob, ArrayBuffer, Uint8Array, setTimeout: (fn, ms) => timers.push({ fn, ms }),
        URL: { createObjectURL(blob) { downloads.push({ blob }); return 'blob:test'; }, revokeObjectURL() { events.push('revoke'); } },
        alert: message => alerts.push(message), confirm: () => true, toast: message => alerts.push(message),
        document: { getElementById: getNode, body: { appendChild() {} }, createElement() {
            return { click() { downloads.at(-1).filename = this.download; events.push('download'); }, remove() {} };
        } } };
    const createOrganizer = new Function(...Object.keys(context), fs.readFileSync(process.env.ORGANIZER_SOURCE || path.join(__dirname, '../organizer.js'), 'utf8') + '\nreturn PDFOrganizer;');
    const Organizer = createOrganizer(...Object.values(context));
    const org = Object.create(Organizer.prototype);
    Object.assign(org, { files: [file], pages: [{ type: 'pdf', fileIndex: 0, pageIndex: 0, rotation: 90, selected }],
        encrypted: {}, historyIndex: 4, savedHistoryIndex: 1, baseFilename: 'input', exportSelectedMode: selected,
        dirHandle: null, isSaving: false, isChoosingDirectory: false });
    const output = { blob: null, closed: false, aborted: false };
    const handle = { name: 'Đã chọn.pdf', async createWritable() {
        events.push('create-writable');
        return { async write(blob) { output.blob = blob; events.push('write'); },
            async close() { output.closed = true; events.push('close'); },
            async abort() { output.aborted = true; events.push('abort'); } };
    } };
    window.showSaveFilePicker = async () => { events.push('picker'); return handle; };
    return { org, nodes, getNode, events, alerts, downloads, timers, window, output, handle };
}

async function verifyPDF(blob, expectedWidths, rotations = expectedWidths.map(() => 90)) {
    assert.ok(blob, 'PDF bytes were produced');
    assert.equal(blob.type, 'application/pdf');
    const doc = await PDFLib.PDFDocument.load(await blob.arrayBuffer());
    assert.deepEqual(doc.getPages().map(p => p.getWidth()), expectedWidths);
    assert.deepEqual(doc.getPages().map(p => p.getRotation().angle), rotations);
}

test('generation prepares a real PDF link and keeps unsaved history retryable', async () => {
    const e = await setup();
    await e.org.executeSave();
    assert.equal(e.downloads.length, 1);
    await verifyPDF(e.downloads[0].blob, [300]);
    assert.equal(e.getNode('po-save-download-link').download, 'Bản vẽ.pdf');
    assert.equal(e.getNode('po-save-download-link').hidden, false);
    assert.equal(e.events.includes('download'), false);
    assert.equal(e.events.includes('picker'), false);
    assert.equal(e.org.savedHistoryIndex, 1);
    assert.equal(e.org.lastExportedHistoryIndex, 4);
    assert.equal(e.org.isSaving, false);
});

test('concurrent generation clicks create one PDF', async () => {
    const e = await setup();
    await Promise.all([e.org.executeSave(), e.org.executeSave()]);
    assert.equal(e.downloads.length, 1);
});

test('selected-page export preserves the full document and its dirty state', async () => {
    const e = await setup({selected:true});
    e.org.pages.push({type:'pdf',fileIndex:0,pageIndex:1,rotation:0,selected:false});
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[300]);
    assert.equal(e.org.pages.length,2);
    assert.equal(e.org.savedHistoryIndex,1);
});

test('blank-only documents export without a source file', async () => {
    const e = await setup();
    e.org.files=[];
    e.org.pages=[{type:'blank',width:595,height:842}];
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[595],[0]);
});

for (const name of ['a/b','a\\b','a:b','CON.pdf','trailing.']) {
    test('rejects unsafe filename '+name+' before generating output', async () => {
        const e=await setup({name});
        await e.org.executeSave();
        assert.equal(e.downloads.length,0);
        assert.match(e.alerts[0],/Tên file không hợp lệ/);
        assert.equal(e.org.savedHistoryIndex,1);
        assert.equal(e.getNode('po-save-confirm').disabled,false);
    });
}

test('reordered duplicates save correctly after deleting source pages', async () => {
    const e=await setup();
    e.org.pages=[2,2,0].map((pageIndex,i)=>({type:'pdf',fileIndex:0,pageIndex,rotation:i===1?180:90}));
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[320,320,300],[90,180,90]);
});

test('multiple sources retain page order', async () => {
    const e=await setup();
    e.org.files.push(e.org.files[0]);
    e.org.pages=[{type:'pdf',fileIndex:1,pageIndex:2,rotation:0},{type:'pdf',fileIndex:0,pageIndex:1,rotation:180}];
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[320,310],[0,180]);
});

test('export freezes page order and properties while the source is read', async () => {
    const e=await setup();
    const read=e.org.files[0].arrayBuffer;
    e.org.files[0].arrayBuffer=async()=>{
        e.org.pages[0].rotation=180;
        e.org.pages.push({type:'blank',width:100,height:100});
        e.org.historyIndex=5;
        return read();
    };
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[300],[90]);
    assert.equal(e.org.lastExportedHistoryIndex,4);
    assert.equal(e.org.historyIndex,5);
});

test('export includes a draft committed before its revision is frozen', async () => {
    const e=await setup();
    e.org.activeEditDiv={};
    e.org.commitEdit=async()=>{
        e.org.pages=[{type:'blank',width:123,height:234}];
        e.org.activeEditDiv=null;
        e.org.historyIndex=5;
        return true;
    };
    await e.org.executeSave();
    await verifyPDF(e.downloads[0].blob,[123],[0]);
    assert.equal(e.org.lastExportedHistoryIndex,5);
});

test('rejected draft produces no output and remains retryable', async () => {
    const e=await setup();
    e.org.activeEditDiv={};
    e.org.commitEdit=async()=>false;
    await e.org.executeSave();
    assert.equal(e.downloads.length,0);
    assert.equal(e.org.isSaving,false);
    assert.equal(e.org.savedHistoryIndex,1);
});
