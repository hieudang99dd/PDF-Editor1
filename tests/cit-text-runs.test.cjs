const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const ctx={};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../scripts/cit-original/text_runs.js'),'utf8'),ctx);
const differs=ctx.runsDiffer;
const run=(text,extra={})=>({text,family:'Helvetica',size:12,rgba:255,...extra});
test('native comparison retains fractional font-size edits',()=>{
  assert.equal(differs([run('A',{size:12.2})],[run('A',{size:12.1})]),true);
  assert.equal(differs([run('A',{size:12.000001})],[run('A')]),false);
});
test('run splits, empty runs and Vietnamese surrogate pairs compare without false changes',()=>{
  const text='ĐƯỜNG 🛣️';
  assert.equal(differs([run(text)],[run(''),run(text.slice(0,7)),run(text.slice(7))]),false);
  assert.equal(differs([run('')],[]),false);
  assert.equal(differs([run('ĐƯỜNG')],[run('ĐƯỜNG MỚI')]),true);
});
test('style change at a run boundary and atomic glyph changes are retained',()=>{
  assert.equal(differs([run('ab')],[run('a'),run('b',{bold:true})]),true);
  assert.equal(differs([run('x',{atomic:true})],[run('x')]),true);
});
test('large text compares without flattening per-character style objects',()=>{
  const text='đ'.repeat(500000);
  assert.equal(differs([run(text)],[run(text.slice(0,12345)),run(text.slice(12345))]),false);
});
