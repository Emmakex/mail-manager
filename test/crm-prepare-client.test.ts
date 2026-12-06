// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCrmPrepareClient} from '../src/crm-prepare-client.ts';
test('fixed Unix framing, bounded response and no fallback',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'crm-prep-')),path=join(dir,'socket');
  const input={brand:'kairoseth' as const,outreach:'OUT-0099',snapshot:'a'.repeat(64)};
  let deny=false;
  const server=createServer({allowHalfOpen:true},conn=>{
    const parts:Buffer[]=[];conn.on('data',p=>parts.push(p));conn.on('end',()=>{
      const frame=Buffer.concat(parts);assert.equal(frame.readUInt32BE(0),frame.length-4);
      assert.deepEqual(JSON.parse(frame.subarray(4).toString()),input);
      const data=Buffer.from(JSON.stringify(deny?{ok:false,error:'denied'}:{ok:true,result:{fixture:true}}));
      const h=Buffer.alloc(4);h.writeUInt32BE(data.length);conn.end(Buffer.concat([h,data]));
    });
  }).listen(path);await once(server,'listening');
  try{
    const client=createCrmPrepareClient(path);assert.deepEqual(await client(input),{fixture:true});
    deny=true;await assert.rejects(client(input));
    await assert.rejects(createCrmPrepareClient(join(dir,'absent'))(input));
  }finally{await new Promise<void>(ok=>server.close(()=>ok()));await rm(dir,{recursive:true,force:true});}
});
