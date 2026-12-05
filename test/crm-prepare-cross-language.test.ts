// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {createCrmPrepareClient} from '../src/crm-prepare-client.ts';
function processFixture(dir:string,mode:string){
  const child=spawn('python3',['-B','test/crm-prepare-fixture.py',dir,mode],{stdio:['pipe','pipe','pipe']});
  const done=new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('exit',ok);});
  const rl=createInterface({input:child.stdout});
  const first=new Promise<string>((ok,fail)=>{rl.once('line',ok);child.once('exit',()=>fail(Error('fixture exited before readiness')));});
  child.stderr.resume();return {child,done,first,rl};
}
test('real TypeScript client to Python CRM reservation; shared lock rejects second process', {timeout:30000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'crm-xlang-'));
  const all:ChildProcessWithoutNullStreams[]=[];
  try{
    const holder=processFixture(dir,'hold');all.push(holder.child);assert.equal(await holder.first,'LOCKED');
    const server=processFixture(dir,'serve');all.push(server.child);
    const {snapshot}=JSON.parse(await server.first);
    const input={brand:'kairoseth' as const,outreach:'OUT-0099',snapshot};
    const client=createCrmPrepareClient(join(dir,'socket'));
    await assert.rejects(client(input));
    holder.child.stdin.end('x');assert.equal(await holder.done,0);
    const result=await client(input) as Record<string,unknown>;
    assert.equal(result.estado,'prepared');assert.equal(result.envio_autorizado,false);
    assert.deepEqual(await client(input),result);
    assert.equal(await server.done,0);
  }finally{for(const child of all)if(child.exitCode===null)child.kill();await rm(dir,{recursive:true,force:true});}
});
