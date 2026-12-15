// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Outbox,executeApproved,draftSchema} from '../src/outbox.ts';
import {buildMail} from '../src/send.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {parseOwnerDraft} from '../src/owner-draft-reader.ts';
import {executeOwnerDispatch,signOwnerDispatch} from '../src/owner-reviewed-dispatch.ts';
import {reserveCommercialDispatch} from '../src/owner-dispatch-profile.ts';
import {replyReferenceSchema} from '../src/crm-prepare-tool.ts';
import {approvedPresentation} from '../src/reviewed-send.ts';

const first={brand:'kairoseth' as const,leadId:'LEAD-9999',to:'team@partner.invalid',subject:'Partner proposal',body:'Synthetic first contact',basis:'Explicit test invitation',evidenceUrl:'https://partner.invalid/collaboration'};
const from='sender@ours.invalid';
async function fixture(box:Outbox){
  const original=box.prepare(first,from);
  const receipt=await executeApproved(box,original.id,original.digest,{enabled:true,verify(){},send:async()=>true});
  const input={brand:first.brand,replyId:'REP-9999',leadId:first.leadId,originalId:original.id,uid:7,uidValidity:'1234',
    expectedFrom:'person@partner.invalid',expectedMessageId:'<reply+fixture@partner.invalid>',subject:'Re: '+first.subject,body:'Thank you. Can we arrange a call?',basis:'Explicit preparation of the synthetic incoming reply'};
  const source={uid:input.uid,uidValidity:input.uidValidity,from:[input.expectedFrom],subject:input.subject,messageId:input.expectedMessageId,inReplyTo:receipt.messageId!};
  return {original,receipt,input,source};
}
test('reply reservation preserves first-contact row; exact private approval and SMTP headers; no second dispatch',async()=>{
  const box=new Outbox(':memory:'),plans=new DatabaseSync(':memory:');
  try{
    const f=await fixture(box),r=box.prepareReply(f.input,from,f.source),d=box.draft(r.id);
    assert.equal(r.status,'prepared');
    assert.equal(box.receipt(f.original.id).status,'accepted');
    assert.equal(box.receipt(r.id).messageId,null);
    assert.deepEqual(parseOwnerDraft(d,r.id),d);
    assert.equal(d.to,f.input.expectedFrom);
    assert.throws(()=>box.prepareReply(f.input,from,f.source));
    assert.throws(()=>box.prepareReply({...f.input,replyId:'REP-9998'},from,f.source));
    assert.throws(()=>box.prepare({...first,leadId:'LEAD-9998',to:d.to},from));
    let calls=0;
    await assert.rejects(executeApproved(box,r.id,r.digest,{enabled:true,verify(){},send:async()=>{calls++;return true;}}));
    const review=new OwnerReviewPlans(plans,box.db),now=1000,session='a'.repeat(64),p=review.begin(r.id,session,now);
    assert.equal(p.thread?.incomingMessageId,f.input.expectedMessageId);
    assert.throws(()=>review.decide({planId:p.planId,draftId:r.id,digest:'0'.repeat(64),decision:'approve'},session,now+1));
    const decision=review.decide({planId:p.planId,draftId:r.id,digest:r.digest,decision:'approve'},session,now+1);
    assert.equal(decision.state,'consumed');
    if(decision.state!=='consumed')throw Error('missing manifest');
    const m=decision.manifest,key=Buffer.alloc(32,9),grant=signOwnerDispatch(m,key,now+2);
    const transport={assertSender(draft:typeof d){assert.equal(draft.from,from);},readManifest(){return m;},readPdf(){throw Error('No attachment');},
      reserve(draft:typeof d){reserveCommercialDispatch(box,draft,m,now+2);},
      async send(draft:typeof d,messageId:string){const mail=buildMail(draft,messageId);assert.equal(mail.inReplyTo,f.input.expectedMessageId);assert.deepEqual(mail.references,[f.receipt.messageId,f.input.expectedMessageId]);assert.equal(mail.to,f.input.expectedFrom);calls++;return true;}};
    await assert.rejects(executeOwnerDispatch(box,grant,key,transport,false,()=>now+2));
    assert.equal(calls,0);
    const sent=await executeOwnerDispatch(box,grant,key,transport,true,()=>now+2);
    assert.equal(sent.status,'accepted');assert.equal(sent.deliveryConfirmed,false);assert.equal(calls,1);
    await assert.rejects(executeOwnerDispatch(box,grant,key,transport,true,()=>now+2));
    assert.equal(calls,1);
  }finally{plans.close();box.close();}
});
test('source mismatch, cross-domain recipient, unaccepted original, header injection and duplicate source fail closed',async()=>{
  const box=new Outbox(':memory:');
  try{
    const f=await fixture(box);
    for(const source of [{...f.source,uid:8},{...f.source,uidValidity:'999'},{...f.source,from:['other@partner.invalid']},{...f.source,from:[f.input.expectedFrom,'other@partner.invalid']},{...f.source,inReplyTo:'<unrelated@partner.invalid>'},{...f.source,messageId:'<bad@partner.invalid>\r\nBcc: other@invalid.test'},{...f.source,subject:'Changed'}])
      assert.throws(()=>box.prepareReply(f.input,from,source));
    assert.throws(()=>box.prepareReply({...f.input,expectedFrom:'person@other.invalid'},from,{...f.source,from:['person@other.invalid']}));
    assert.throws(()=>box.prepareReply({...f.input,brand:'fliparas'},from,f.source));
    assert.throws(()=>box.prepareReply({...f.input,subject:'Re: changed'},from,f.source));
    const p=box.prepare({...first,leadId:'LEAD-9998',to:'other@partner.invalid'},from);
    assert.throws(()=>box.prepareReply({...f.input,originalId:p.id,leadId:p.leadId},from,f.source));
    assert.throws(()=>draftSchema.parse({...first,thread:{}}));
    assert.throws(()=>replyReferenceSchema.parse({brand:first.brand,reply:'REP-9999',snapshot:'a'.repeat(64),body:'raw'}));
    assert.equal(box.db.prepare("SELECT 1 FROM sqlite_master WHERE name='reply_drafts'").get(),undefined);
  }finally{box.close();}
});
test('both original and reply suppressions apply before reservation and during review/claim; attachments denied',async()=>{
  for(const which of ['original','reply'] as const){
    const box=new Outbox(':memory:'),plans=new DatabaseSync(':memory:');
    try{
      const f=await fixture(box),r=box.prepareReply(f.input,from,f.source),d=box.draft(r.id);
      assert.throws(()=>approvedPresentation({id:d.id,digest:d.digest,expiresAt:2000,format:'html-v1',attachment:{filename:'test.pdf',size:5,sha256:'a'.repeat(64)}},d,()=>{throw Error('must not read');},1000),/Reply attachments/);
      box.suppress(which==='original'?first.to:f.input.expectedFrom,'owner-block');
      assert.throws(()=>new OwnerReviewPlans(plans,box.db).begin(r.id,'b'.repeat(64),1000));
      assert.throws(()=>box.claim(r.id,r.digest));
      assert.throws(()=>box.prepareReply({...f.input,replyId:'REP-9998',expectedMessageId:'<new@partner.invalid>'},from,{...f.source,messageId:'<new@partner.invalid>'}));
      assert.equal(box.receipt(r.id).status,'prepared');
    }finally{plans.close();box.close();}
  }
});
test('thread changes invalidate the immutable digest',async()=>{
  const box=new Outbox(':memory:');
  try{
    const f=await fixture(box),r=box.prepareReply(f.input,from,f.source),d=box.draft(r.id);
    const changed={...d,thread:{...d.thread!,incomingMessageId:'<other@partner.invalid>'}};
    assert.throws(()=>parseOwnerDraft(changed,r.id));
    box.db.prepare('UPDATE reply_drafts SET payload=? WHERE id=?').run(JSON.stringify(changed),r.id);
    assert.throws(()=>box.draft(r.id));
  }finally{box.close();}
});

test('root-pinned text reply recovery preserves consumed approval, expiry and fresh private confirmation',async()=>{
  const {OwnerDispatchRecovery}=await import('../src/owner-dispatch-recovery.ts');
  const {OwnerDispatchPlans}=await import('../src/owner-dispatch-plans.ts');
  const {OwnerSessions}=await import('../src/owner-review-session.ts');
  const box=new Outbox(':memory:'),db=new DatabaseSync(':memory:'),now=100000;
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('f'.repeat(64));
  assert.ok(token);
  const key=Buffer.alloc(32,9);
  let calls=0;
  try{
    const f=await fixture(box),r=box.prepareReply(f.input,from,f.source),d=box.draft(r.id);
    const review=new OwnerReviewPlans(db,box.db),p=review.begin(r.id,token,now-2);
    const decision=review.decide({planId:p.planId,draftId:r.id,digest:r.digest,decision:'approve'},token,now-1);
    if(decision.state!=='consumed')throw Error('missing manifest');
    const m=decision.manifest,permit={purpose:'owner-text-reply-recovery-v1',recoveryId:'b'.repeat(64),manifest:m,expiresAt:now+60000};
    const makeRecovery=()=>new OwnerDispatchRecovery(db,permit,()=>now);
    assert.throws(()=>new OwnerDispatchRecovery(db,{...permit,purpose:'owner-dispatch-recovery-v1'},()=>now));
    assert.throws(()=>new OwnerDispatchRecovery(db,{...permit,expiresAt:m.expiresAt+1},()=>now));
    assert.throws(()=>new OwnerDispatchRecovery(db,{...permit,manifest:{...m,expiresAt:m.expiresAt+1}},()=>now).available(r.id));
    assert.throws(()=>new OwnerDispatchRecovery(db,{...permit,manifest:{...m,digest:'0'.repeat(64)}},()=>now).available(r.id));
    assert.throws(()=>new OwnerDispatchRecovery(db,permit,()=>m.expiresAt).available(r.id));
    const make=(draft=d)=>new OwnerDispatchPlans(sessions,async()=>draft,async()=>{calls++;throw Error('synthetic preclaim failure');},key,()=>now,makeRecovery());
    const notReply=make({...d,thread:undefined});
    try{await assert.rejects(notReply.recover(r.id,token));}finally{notReply.close();}
    const dispatch=make();
    try{
      const offer=await dispatch.recover(r.id,token);assert.ok(offer);
      const preview=await dispatch.preview(offer.planId,token);
      assert.equal(preview.thread?.incomingMessageId,f.input.expectedMessageId);
      assert.equal(preview.manifest.expiresAt,m.expiresAt);
      assert.equal(calls,0);
      await assert.rejects(dispatch.dispatch(offer.planId,token,'0'.repeat(64)));
      assert.equal(calls,0);
      await assert.rejects(dispatch.dispatch(offer.planId,token,preview.csrf));
      assert.equal(calls,1);
      assert.equal(box.receipt(r.id).status,'prepared');
      assert.equal(db.prepare("SELECT state FROM owner_review_plans WHERE id=?").get(p.planId)?.state,'consumed');
      const restarted=make();
      try{await assert.rejects(restarted.recover(r.id,token));assert.equal(calls,1);}finally{restarted.close();}
    }finally{dispatch.close();}
  }finally{db.close();box.close();}
});
