// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Socket} from 'node:net';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exchangeCommercialStorage} from '../src/commercial-pdf-storage-channel.ts';
import type {CommercialStorageRequest} from '../src/commercial-pdf-worker.ts';
function input():CommercialStorageRequest{
  const deadline=Date.now()+60000;
  return {payload:{purpose:'commercial-pdf-worker-v1',binding:{purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:deadline},reference:'synthetic',referenceCommitment:'d'.repeat(64),deadline},mac:'e'.repeat(64)};
}
async function fixture(handle:(conn:Socket)=>void,fn:(path:string)=>Promise<void>){
  const dir=mkdtempSync(join(tmpdir(),'commercial-channel-')),path=join(dir,'worker.sock'),connections=new Set<Socket>();
  const server=createServer({allowHalfOpen:true},conn=>{connections.add(conn);conn.on('error',()=>{});conn.on('close',()=>connections.delete(conn));handle(conn);}).listen(path);
  await once(server,'listening');
  try{await fn(path);}finally{for(const conn of connections)conn.destroy();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
}
function frame(value:unknown){const b=Buffer.from(JSON.stringify(value)),h=Buffer.alloc(4);h.writeUInt32BE(b.length);return Buffer.concat([h,b]);}
test('commercial channel keeps owner connected and accepts one bounded reply',async()=>{
  const request=input();
  await fixture(conn=>{
    let all=Buffer.alloc(0);
    conn.on('data',b=>{all=Buffer.concat([all,b]);if(all.length>=4&&all.length===4+all.readUInt32BE(0)){
      assert.deepEqual(JSON.parse(all.subarray(4).toString()),request);conn.end(frame({ok:true,result:{synthetic:true}}));
    }});
  },async path=>assert.deepEqual(await exchangeCommercialStorage(path,request,()=>true),{synthetic:true}));
});
test('commercial channel rejects oversized and malformed replies',async()=>{
  for(const payload of [Buffer.alloc(4101),Buffer.from('bad')]){
    await fixture(conn=>conn.once('data',()=>conn.end(payload)),async path=>{await assert.rejects(exchangeCommercialStorage(path,input(),()=>true));});
  }
});
test('revoking owner session disconnects active private channel',async()=>{
  let active=true,closed=false;
  await fixture(conn=>{conn.once('data',()=>{active=false;});conn.once('end',()=>{closed=true;conn.end();});},async path=>{
    await assert.rejects(exchangeCommercialStorage(path,input(),()=>active));
    for(let i=0;i<50&&!closed;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(closed,true);
  });
});
