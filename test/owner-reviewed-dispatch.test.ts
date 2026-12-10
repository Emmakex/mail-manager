// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Outbox} from '../src/outbox.ts';
import {sha256,reviewedSchema} from '../src/reviewed-send.ts';
import {executeOwnerDispatch,signOwnerDispatch,type OwnerDispatchTransport} from '../src/owner-reviewed-dispatch.ts';
import {OwnerDispatchPlans} from '../src/owner-dispatch-plans.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
const now=100000;
function fixture(accepted=true){
  const box=new Outbox(':memory:'),key=Buffer.alloc(32,7),bytes=Buffer.from('%PDF-1.4\nfixture');
  const prepared=box.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Exact message',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const draft=box.draft(prepared.id),manifest=reviewedSchema.parse({id:draft.id,digest:draft.digest,expiresAt:now+120000,format:'html-v1',attachment:{filename:'fixture.pdf',size:bytes.length,sha256:sha256(bytes)}});
  let calls=0,alter=false,corrupt=false;
  const transport:OwnerDispatchTransport={assertSender(d){assert.equal(d.from,draft.from);},
    readManifest(){return alter?{...manifest,attachment:{...manifest.attachment,filename:'different.pdf'}}:manifest;},
    readPdf(){return corrupt?Buffer.from('wrong'):Buffer.from(bytes);},
    async send(d,id,p){calls++;assert.equal(d.to,draft.to);assert.equal(id,'<'+draft.id+'@example.invalid>');assert.deepEqual(p.attachment?.content,bytes);return accepted;}
  };
  return {box,key,draft,manifest,transport,calls:()=>calls,alter:()=>{alter=true;},corrupt:()=>{corrupt=true;}};
}
test('exact signed grant with approved PDF submits once; disabled, forged and replay denied',async()=>{
  const f=fixture();
  try{
    const grant=signOwnerDispatch(f.manifest,f.key,now);
    await assert.rejects(executeOwnerDispatch(f.box,grant,f.key,f.transport,false,()=>now));
    await assert.rejects(executeOwnerDispatch(f.box,{...grant,mac:'0'.repeat(64)},f.key,f.transport,true,()=>now));
    await assert.rejects(executeOwnerDispatch(f.box,grant,f.key,f.transport,true,()=>now+60000));
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
    const r=await executeOwnerDispatch(f.box,grant,f.key,f.transport,true,()=>now);
    assert.equal(r.status,'accepted');assert.equal(r.deliveryConfirmed,false);
    await assert.rejects(executeOwnerDispatch(f.box,grant,f.key,f.transport,true,()=>now));
    assert.equal(f.calls(),1);
  }finally{f.box.close();}
});
test('modified manifest, corrupted PDF and suppression stop before claim',async()=>{
  for(const mode of ['alter','corrupt','suppress'] as const){
    const f=fixture();try{
      const grant=signOwnerDispatch(f.manifest,f.key,now);
      if(mode==='suppress')f.box.suppress(f.draft.to,'owner-block');else f[mode]();
      await assert.rejects(executeOwnerDispatch(f.box,grant,f.key,f.transport,true,()=>now));
      assert.equal(f.box.receipt(f.draft.id).status,'prepared');assert.equal(f.calls(),0);
    }finally{f.box.close();}
  }
});
test('browser approval and SMTP confirmation remain separate; uncertain transport is never replayed',async()=>{
  const f=fixture(false),sessions=new OwnerSessions(async()=>true,()=>now);
  const token=await sessions.login('f'.repeat(64));assert.ok(token);
  const plans=new OwnerDispatchPlans(sessions,async()=>f.draft,g=>executeOwnerDispatch(f.box,g,f.key,f.transport,true,()=>now),f.key,()=>now);
  try{
    const p=await plans.offer(f.manifest,token),v=await plans.preview(p.planId,token);
    assert.equal(v.to,f.draft.to);assert.equal(f.calls(),0);
    await assert.rejects(plans.dispatch(p.planId,token,'0'.repeat(64)));
    assert.equal(f.calls(),0);
    const r=await plans.dispatch(p.planId,token,v.csrf);
    assert.equal(r.status,'uncertain');assert.equal(f.calls(),1);
    await assert.rejects(plans.dispatch(p.planId,token,v.csrf));
    assert.equal(f.calls(),1);
  }finally{plans.close();f.box.close();}
});

test('root-pinned recovery creates a fresh browser decision once, even across restart',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {OwnerDispatchRecovery}=await import('../src/owner-dispatch-recovery.ts');
  const {attachmentBindingDigest}=await import('../src/owner-attachment-approval.ts');
  const {commercialPdfBindingSchema}=await import('../src/commercial-pdf-stage.ts');
  const f=fixture(),db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>now);
  const token=await sessions.login('f'.repeat(64));assert.ok(token);
  const b=commercialPdfBindingSchema.parse({purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:f.draft.id,draftDigest:f.draft.digest,attachment:f.manifest.attachment,expiresAt:f.manifest.expiresAt});
  db.exec('CREATE TABLE owner_attachment_approvals(draft_id TEXT,binding TEXT,binding_digest TEXT,digest TEXT,decided_at INTEGER,expires_at INTEGER,state TEXT)');
  db.prepare('INSERT INTO owner_attachment_approvals VALUES(?,?,?,?,?,?,?)').run(f.draft.id,JSON.stringify(b),attachmentBindingDigest(b),f.draft.digest,now-1,now+1000,'consumed');
  const permit={purpose:'owner-dispatch-recovery-v1',recoveryId:'b'.repeat(64),manifest:f.manifest,expiresAt:now+60000};
  const recovery=new OwnerDispatchRecovery(db,permit,()=>now);
  let calls=0;
  const make=()=>new OwnerDispatchPlans(sessions,async()=>f.draft,async()=>{calls++;throw Error('synthetic preclaim failure');},f.key,()=>now,new OwnerDispatchRecovery(db,permit,()=>now));
  const plans=make();
  try{
    assert.equal(await plans.recover('unrelated',token),null);
    const p=await plans.recover(f.draft.id,token);assert.ok(p);
    const v=await plans.preview(p.planId,token);
    assert.equal(calls,0);
    await assert.rejects(plans.dispatch(p.planId,token,'0'.repeat(64)));assert.equal(calls,0);
    await assert.rejects(plans.dispatch(p.planId,token,v.csrf));assert.equal(calls,1);
    assert.throws(()=>recovery.available(f.draft.id));
    const restarted=make();try{await assert.rejects(restarted.recover(f.draft.id,token));assert.equal(calls,1);}finally{restarted.close();}
    assert.throws(()=>new OwnerDispatchRecovery(db,{...permit,expiresAt:f.manifest.expiresAt+1},()=>now));
  }finally{plans.close();db.close();f.box.close();}
});
