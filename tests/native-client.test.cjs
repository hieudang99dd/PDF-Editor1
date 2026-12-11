const {test}=require('node:test');
const assert=require('node:assert/strict');
test('failed worker transfer clears pending request and permits retry',async()=>{
  const previous=global.Worker;
  let worker;
  global.Worker=class {
    constructor(){worker=this;this.fail=true;}
    postMessage(msg){if(this.fail) throw new Error('DataCloneError');this.msg=msg;}
    terminate(){this.terminated=true;}
  };
  try {
    const {NativeTextClient}=await import('../pdf-native-client.mjs');
    const client=new NativeTextClient();
    await assert.rejects(client.rewrite(new Uint8Array([1]),[]),/DataClone/);
    assert.equal(client.pending.size,0);
    assert.equal(client.closed,undefined);
    worker.fail=false;
    const output=client.rewrite(new Uint8Array([2]),[]);
    worker.onmessage({data:{id:worker.msg.id,result:{ok:true}}});
    assert.deepEqual(await output,{ok:true});
    const failed=client.rewrite(new Uint8Array([3]),[]);
    worker.onmessageerror();
    await assert.rejects(failed,/Không đọc được/);
    assert.equal(client.pending.size,0);
    assert.equal(worker.terminated,true);
    await assert.rejects(client.rewrite(new Uint8Array([4]),[]),/đã đóng/);
  } finally {global.Worker=previous;}
});
