// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {Outbox} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
import {OwnerReviewController,REVIEW_TTL_MS,FRESH_AUTH_MS} from '../src/owner-review-controller.ts';
import {verifyOwnerGrant} from '../src/owner-review-grant.ts';

function fixture(){
  const box=new Outbox(':memory:'),keys=generateKeyPairSync('ed25519');
  const draft=box.draft(box.prepare({brand:'kairoseth',leadId:'LEAD-9999',
    to:'recipient@example.invalid',subject:'Synthetic review',
    body:'Synthetic text only',basis:'Explicit test invitation',
    evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
  const pdf=Buffer.from('%PDF-1.4\nsynthetic test fixture\n%%EOF');
  const attachment={filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)};
  let now=1700000000000;
  const session={subject:'owner-test',sessionId:randomBytes(32).toString('base64url'),
    authenticatedAt:now,expiresAt:now+60*60*1000};
  const origin='https://owner.example.invalid';
  const config={origin,expectedOwner:session.subject,signingKey:keys.privateKey,outbox:box.db,clock:()=>now};
  const controller=new OwnerReviewController(config);
  const open=()=>{const p=controller.open(session,draft.id,attachment,pdf);
    const csrf=p.html.match(/name="csrf" value="([^"]+)"/)?.[1];
    assert.ok(csrf);return {...p,csrf};};
  const request=(csrf:string)=>({method:'POST',origin,action:'approve' as const,body:{csrf,confirm:'yes'}});
  return {box,keys,draft,pdf,attachment,session,origin,controller,config,open,request,
    advance:(ms:number)=>{now+=ms;},now:()=>now};
}

test('verified owner reviews exact bytes and receives one valid grant; never sends',()=>{
  const f=fixture();
  try{
    const p=f.open();
    assert.throws(()=>f.controller.decide(f.session,p.reviewId,f.request(p.csrf)),/document/);
    const doc=f.controller.document(f.session,p.reviewId);
    assert.deepEqual(doc.bytes,f.pdf);
    assert.equal(doc.headers['Content-Disposition'],'attachment; filename="profile.pdf"');
    // Mutating a returned copy cannot change the approved bytes.
    doc.bytes.fill(0);
    const r=f.controller.decide(f.session,p.reviewId,f.request(p.csrf));
    assert.equal(r.decision,'grant');
    if(r.decision!=='grant')throw Error('Missing grant');
    const v=verifyOwnerGrant(r.grant,r.signature,{publicKey:f.keys.publicKey,
      expectedOwner:f.session.subject,draft:f.draft,pdf:r.pdf,now:f.now()});
    assert.equal(v.approval.id,f.draft.id);
    assert.deepEqual(r.pdf,f.pdf);
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
    assert.throws(()=>f.controller.decide(f.session,p.reviewId,f.request(p.csrf)),/unavailable/);
  }finally{f.box.close();}
});

test('wrong owner, session, origin, CSRF, method or confirmation are rejected',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.controller.open({...f.session,subject:'other'},f.draft.id,f.attachment,f.pdf));
    const p=f.open();
    const wrong={...f.session,sessionId:randomBytes(32).toString('base64url')};
    assert.throws(()=>f.controller.document(wrong,p.reviewId));
    f.controller.document(f.session,p.reviewId);
    const r=f.request(p.csrf);
    assert.throws(()=>f.controller.decide(wrong,p.reviewId,r));
    for(const bad of [{...r,method:'GET'},{...r,origin:'https://other.invalid'},
      {...r,body:{csrf:randomBytes(32).toString('base64url'),confirm:'yes'}},
      {...r,body:{csrf:p.csrf}},{...r,body:{csrf:p.csrf,confirm:'no'}},
      {...r,body:{csrf:p.csrf,confirm:'yes',to:'other@example.invalid'}}])
      assert.throws(()=>f.controller.decide(f.session,p.reviewId,bad));
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
  }finally{f.box.close();}
});

test('rejection and logout invalidate review; rejection creates no grant',()=>{
  const f=fixture();
  try{
    const p=f.open();
    assert.deepEqual(f.controller.decide(f.session,p.reviewId,
      {method:'POST',origin:f.origin,action:'reject',body:{csrf:p.csrf}}),{decision:'rejected'});
    assert.throws(()=>f.controller.document(f.session,p.reviewId));
    const next=f.open();
    f.controller.revoke(f.session.sessionId);
    assert.throws(()=>f.controller.document(f.session,next.reviewId));
  }finally{f.box.close();}
});

test('stale auth, expired challenge, session expiry and blocked recipient fail closed',()=>{
  const f=fixture();
  try{
    const p=f.open();
    f.controller.document(f.session,p.reviewId);
    f.advance(FRESH_AUTH_MS+1);
    assert.throws(()=>f.controller.decide(f.session,p.reviewId,f.request(p.csrf)),/reauthentication/);
    f.advance(REVIEW_TTL_MS);
    assert.throws(()=>f.controller.document(f.session,p.reviewId),/unavailable/);
    assert.throws(()=>f.controller.open({...f.session,expiresAt:f.now()},f.draft.id,f.attachment,f.pdf));
    const q=f.open();
    f.controller.document(f.session,q.reviewId);
    f.box.suppress(f.draft.to,'owner-block');
    assert.throws(()=>f.controller.decide({...f.session,authenticatedAt:f.now()},q.reviewId,f.request(q.csrf)),/blocked/);
  }finally{f.box.close();}
});

test('duplicate pending review and mismatched PDF rejected; restart discards pending challenge',()=>{
  const f=fixture();
  try{
    assert.throws(()=>f.controller.open(f.session,f.draft.id,f.attachment,Buffer.from('%PDF-1.4 changed')));
    const p=f.open();
    assert.throws(()=>f.open(),/pending/);
    const replacement=new OwnerReviewController(f.config);
    assert.throws(()=>replacement.document(f.session,p.reviewId));
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
  }finally{f.box.close();}
});

 test('no attachment is explicit, never requires or grants a PDF download, and still needs exact fresh owner confirmation',()=>{
 const f=fixture();try{
 assert.throws(()=>f.controller.open(f.session,f.draft.id,null,f.pdf),/Unexpected attachment/);
 const p=f.controller.open(f.session,f.draft.id,null,Buffer.alloc(0));
 assert.match(p.html,/Sin adjuntos/);
 assert.doesNotMatch(p.html,/Descargar PDF/);
 assert.throws(()=>f.controller.document(f.session,p.reviewId),/no attachment/);
 const csrf=p.html.match(/name="csrf" value="([^"]+)"/)?.[1];assert.ok(csrf);
 assert.throws(()=>f.controller.decide(f.session,p.reviewId,{...f.request(csrf),body:{csrf,confirm:'no'}}));
 const r=f.controller.decide(f.session,p.reviewId,f.request(csrf));
 if(r.decision!=='grant')throw Error('Missing grant');
 assert.equal(r.grant.attachment,null);assert.equal(r.pdf.length,0);
 const verified=verifyOwnerGrant(r.grant,r.signature,{publicKey:f.keys.publicKey,expectedOwner:f.session.subject,draft:f.draft,pdf:r.pdf,now:f.now()});
 assert.equal(verified.approval.attachment,undefined);assert.equal(f.box.receipt(f.draft.id).status,'prepared');
 assert.throws(()=>f.controller.decide(f.session,p.reviewId,f.request(csrf)),/unavailable/);
 }finally{f.box.close();}
 });
