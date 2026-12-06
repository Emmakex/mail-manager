// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {createOwnerApprovalClient} from '../src/owner-approval-client.ts';
const fixture=fileURLToPath(new URL('./owner-approval-broker-fixture.py',import.meta.url));
test('real Node client → Python SO_PEERCRED broker → Node publisher and SQLite; denied peer and replay fail closed',{skip:process.getuid?.()===0,timeout:45000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-owner-cross-'));
  const box=new Outbox(join(dir,'outbox.sqlite')),db=new DatabaseSync(join(dir,'review.sqlite'));
  const plans=new OwnerReviewPlans(db,box.db),session='a'.repeat(64);
  try{
    const draft=box.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Synthetic review',body:'Exact synthetic message',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    const p=plans.begin(draft.id,session),request={planId:p.planId,draftId:p.draftId,digest:p.digest};
    const decision=plans.decide({...request,decision:'approve'},session);
    assert.equal(decision.state,'consumed');
    if(decision.state!=='consumed')throw Error('missing decision');
    const sock=join(dir,'broker.sock'),target=join(dir,draft.id+'.json');
    async function run(mode:'allow'|'deny',success:boolean){
      const child=spawn('python3',['-B',fixture,dir,mode,process.execPath],{stdio:['ignore','pipe','pipe']});
      const done=once(child,'exit');
      let stderr='';child.stderr.on('data',v=>{stderr+=v.toString();});
      try{
        await new Promise<void>((resolve,reject)=>{
          let output='';const timer=setTimeout(()=>reject(Error('fixture readiness timeout')),5000);
          child.stdout.on('data',v=>{output+=v.toString();if(output.includes('READY\n')){clearTimeout(timer);resolve();}});
          child.once('error',e=>{clearTimeout(timer);reject(e);});
          child.once('exit',()=>{clearTimeout(timer);reject(Error('fixture exited before readiness'));});
        });
        const client=createOwnerApprovalClient(sock);
        if(success){
          const receipt=await client(request);
          assert.deepEqual(receipt,{id:draft.id,digest:draft.digest,expiresAt:decision.state==='consumed'?decision.manifest.expiresAt:0,approved:true,sent:false});
        }else await assert.rejects(client(request),/not confirmed/);
        const [code]=await done;assert.equal(code,0,stderr);
      }finally{
        if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}
        rmSync(sock,{force:true});
      }
    }
    await run('deny',false);assert.equal(existsSync(target),false);
    await run('allow',true);
    const manifest=readFileSync(target);
    assert.deepEqual(JSON.parse(manifest.toString()),decision.manifest);
    await run('allow',false);
    assert.deepEqual(readFileSync(target),manifest);
    assert.equal(box.receipt(draft.id).status,'prepared');
  }finally{db.close();box.close();rmSync(dir,{recursive:true,force:true});}
});
