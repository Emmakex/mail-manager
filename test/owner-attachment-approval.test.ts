// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync,lstatSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {OwnerAttachmentApproval,readAttachmentApproval} from '../src/owner-attachment-approval.ts';
import {writeExclusiveAttachmentManifest} from '../src/owner-attachment-publisher.ts';
import {makeDraft} from '../src/outbox.ts';
import {sha256,approvedPresentation} from '../src/reviewed-send.ts';
const now=100000;
async function fixture(){
  let clock=now,blocked=false;
  const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>clock);
  const token=await sessions.login('f'.repeat(64));assert.ok(token);
  const draft=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Exact email',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
  const bytes=Buffer.from('%PDF-1.4\nsynthetic'),receipt={reviewId:'a'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:bytes.length,sha256:sha256(bytes)},expiresAt:now+120000,attachmentStored:true,approvalCreated:false,sent:false};
  const plans=new OwnerAttachmentApproval(db,sessions,async()=>{if(blocked)throw Error('draft unavailable');return draft;},()=>clock);
  return {db,sessions,token,draft,bytes,receipt,plans,advance:(n:number)=>{clock=n;},block:()=>{blocked=true;}};
}
test('independent email decision binds exact recipient and attachment, storage receipt alone cannot publish',async()=>{
  const f=await fixture(),dir=mkdtempSync(join(tmpdir(),'owner-pdf-approval-'));
  try{
    const p=await f.plans.begin(f.receipt,f.token),v=await f.plans.preview(p.planId,f.token);
    assert.equal(v.to,f.draft.to);assert.deepEqual(v.binding.attachment,f.receipt.attachment);
    const req={planId:p.planId,draftId:f.draft.id,digest:f.draft.digest,bindingDigest:v.bindingDigest};
    assert.throws(()=>readAttachmentApproval(f.db,req,now));
    const d=await f.plans.decide(p.planId,f.token,v.approve,'approve');
    assert.equal(d.state,'consumed');assert.equal(d.sent,false);
    const approved=readAttachmentApproval(f.db,d.request,now+1);
    assert.throws(()=>readAttachmentApproval(f.db,{...d.request,bindingDigest:'0'.repeat(64)},now+1));
    assert.throws(()=>readAttachmentApproval(f.db,d.request,now+60000));
    await assert.rejects(f.plans.decide(p.planId,f.token,v.approve,'approve'));
    const manifest={id:f.draft.id,digest:f.draft.digest,expiresAt:approved.expiresAt,format:'html-v1',attachment:approved.binding.attachment};
    const stat=lstatSync(dir);
    assert.throws(()=>writeExclusiveAttachmentManifest(dir,stat.uid,stat.gid,manifest,Buffer.from('wrong')));
    assert.deepEqual(readdirSync(dir),[]);
    assert.equal(writeExclusiveAttachmentManifest(dir,stat.uid,stat.gid,manifest,f.bytes).sent,false);
    const pdf=join(dir,f.draft.id+'.pdf'),json=join(dir,f.draft.id+'.json');
    assert.equal(lstatSync(pdf).mode&0o777,0o640);
    assert.deepEqual(approvedPresentation(JSON.parse(readFileSync(json,'utf8')),f.draft,()=>readFileSync(pdf),now+2).attachment?.content,f.bytes);
    assert.throws(()=>writeExclusiveAttachmentManifest(dir,stat.uid,stat.gid,manifest,f.bytes));
    assert.deepEqual(readFileSync(pdf),f.bytes);
  }finally{f.db.close();rmSync(dir,{recursive:true,force:true});}
});
test('rejection, stale session and blocked draft never publish',async()=>{
  const f=await fixture();
  try{
    await assert.rejects(f.plans.begin({...f.receipt,attachmentStored:false},f.token));
    const p=await f.plans.begin(f.receipt,f.token),v=await f.plans.preview(p.planId,f.token);
    f.block();
    await assert.rejects(f.plans.decide(p.planId,f.token,v.approve,'approve'));
    assert.throws(()=>readAttachmentApproval(f.db,{planId:p.planId,draftId:f.draft.id,digest:f.draft.digest,bindingDigest:v.bindingDigest},now));
  }finally{f.db.close();}
  const g=await fixture();
  try{
    const p=await g.plans.begin(g.receipt,g.token),v=await g.plans.preview(p.planId,g.token);
    const r=await g.plans.decide(p.planId,g.token,v.reject,'reject');
    assert.equal(r.state,'rejected');assert.throws(()=>readAttachmentApproval(g.db,r.request,now));
  }finally{g.db.close();}
});
