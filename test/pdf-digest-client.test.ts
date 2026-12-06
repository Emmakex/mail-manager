// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createPdfDigestClient} from '../src/pdf-digest-client.ts';
const input={download_url:'https://files.example.invalid/file?sig=fixture',mime_type:'application/pdf' as const};
const result={size:100,sha256:'a'.repeat(64),mime:'application/pdf',bytesRetrieved:true,attachmentStored:false,approvalCreated:false,sent:false};
test('digest client carries only reference and returns strictly bounded metadata; no retry',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-pdf-')),path=join(dir,'socket');
  let calls=0;
  const server=createServer({allowHalfOpen:true},socket=>{
    const parts:Buffer[]=[];socket.on('data',p=>parts.push(p));socket.on('end',()=>{
      calls++;
      const frame=Buffer.concat(parts);
      assert.equal(frame.readUInt32BE(0),frame.length-4);
      assert.deepEqual(JSON.parse(frame.subarray(4).toString()),input);
      const raw=Buffer.from(JSON.stringify({ok:true,result:calls===1?result:{...result,attachmentStored:true}}));
      const h=Buffer.alloc(4);h.writeUInt32BE(raw.length);socket.end(Buffer.concat([h,raw]));
    });
  }).listen(path);
  await once(server,'listening');
  try{
    const client=createPdfDigestClient(path);
    assert.deepEqual(await client(input),result);
    await assert.rejects(client(input));
    assert.equal(calls,2);
    await assert.rejects(client({...input,path:'/tmp/x'} as typeof input));
    assert.equal(calls,2);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));rmSync(dir,{recursive:true,force:true});}
});
