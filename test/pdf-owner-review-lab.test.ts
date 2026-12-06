// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from '../src/pdf-epoch-fenced-lab.ts';
import {PdfOwnerReviewLab} from '../src/pdf-owner-review-lab.ts';
const password='a'.repeat(64),digest='b'.repeat(64);
const ref={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',mime_type:'application/pdf'};
const deny=/^Error: PDF owner laboratory review rejected\.$/;
function setup(){
  let now=1000;
  const root=mkdtempSync(join(tmpdir(),'pdf-owner-lab-')),a=join(root,'anchor'),l=join(root,'ledger');
  mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
  const anchor=join(a,'anchor.sqlite'),ledger=join(l,'ledger.sqlite'),key=randomBytes(32);
  initializePdfEpochAnchor(anchor,key);
  const store=new EpochFencedPdfLab(anchor,ledger,key,()=>now);store.initializeFreshLedger();
  const sessions=new OwnerSessions(async p=>p===password,()=>now);
  const lab=new PdfOwnerReviewLab(sessions,store,()=>now);
  return {lab,store,sessions,advance:(ms:number)=>now+=ms,prepare:()=>lab.prepareSynthetic(ref,digest,2000),cleanup:()=>{lab.close();store.close();key.fill(0);rmSync(root,{recursive:true,force:true});}};
}
test('independent login and exact owner decision issue one synthetic nonce',async()=>{
  const f=setup();try{
    const p=f.prepare();assert.throws(()=>f.lab.review('oauth-token',p.reviewId),deny);
    const token=await f.sessions.login(password);assert.ok(token);
    const r=f.lab.review(token,p.reviewId);
    for(const s of ['synthetic-secret','fixture-id',token])assert.ok(!JSON.stringify(r).includes(s));
    assert.throws(()=>f.lab.decide(token,r.reject,p.reviewId,'approve'),deny);
    const result=f.lab.decide(token,r.approve,p.reviewId,'approve');
    assert.equal(result.decision,'approve');
    if(result.decision!=='approve')throw Error('expected approval');
    assert.equal(f.store.consumeSynthetic(result.nonce,ref,result.binding,result.review).labMatch,true);
    assert.throws(()=>f.lab.decide(token,r.approve,p.reviewId,'approve'),deny);
    assert.throws(()=>f.store.consumeSynthetic(result.nonce,ref,result.binding,result.review));
  }finally{f.cleanup();}
});
test('reject invalidates approval and does not issue nonce',async()=>{
  const f=setup();try{
    const p=f.prepare(),token=await f.sessions.login(password);assert.ok(token);
    const r=f.lab.review(token,p.reviewId);
    assert.deepEqual(f.lab.decide(token,r.reject,p.reviewId,'reject'),{decision:'reject',syntheticOnly:true});
    assert.throws(()=>f.lab.decide(token,r.approve,p.reviewId,'approve'),deny);
  }finally{f.cleanup();}
});
test('replaced plan and rotated session invalidate prior challenges',async()=>{
  const f=setup();try{
    const p=f.prepare(),t=await f.sessions.login(password);assert.ok(t);
    const r=f.lab.review(t,p.reviewId),next=f.prepare();
    assert.throws(()=>f.lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.throws(()=>f.lab.decide(t,r.approve,next.reviewId,'approve'),deny);
    const nr=f.lab.review(t,next.reviewId),nt=await f.sessions.login(password);assert.ok(nt);
    assert.throws(()=>f.lab.decide(t,nr.approve,next.reviewId,'approve'),deny);
    assert.throws(()=>f.lab.decide(nt,nr.approve,next.reviewId,'approve'),deny);
  }finally{f.cleanup();}
});
test('expiry and live or malformed reference fail closed',async()=>{
  const f=setup();try{
    assert.throws(()=>f.lab.prepareSynthetic({...ref,download_url:'https://real.example.com/a'},digest,2000),deny);
    assert.throws(()=>f.lab.prepareSynthetic(ref,'bad',2000),deny);
    const p=f.prepare(),t=await f.sessions.login(password);assert.ok(t);
    const r=f.lab.review(t,p.reviewId);f.advance(1000);
    assert.throws(()=>f.lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.throws(()=>f.lab.review(t,p.reviewId),deny);
  }finally{f.cleanup();}
});
test('draft approval CSRF cannot authorize PDF; PDF CSRF cannot approve draft',async()=>{
  const f=setup();try{
    const p=f.prepare(),t=await f.sessions.login(password);assert.ok(t);
    const action={purpose:'decide',decision:'approve',draftId:'12345678-1234-4234-8234-123456789abc',planId:'c'.repeat(64),digest} as const;
    const c=f.sessions.issue(t,action);
    assert.throws(()=>f.lab.decide(t,c,p.reviewId,'approve'),deny);
    const r=f.lab.review(t,p.reviewId);
    assert.equal(f.sessions.consume(t,r.approve,action),false);
    assert.equal(f.lab.decide(t,r.approve,p.reviewId,'approve').decision,'approve');
  }finally{f.cleanup();}
});
test('ledger failure consumes owner decision without retry',async()=>{
  const sessions=new OwnerSessions(async p=>p===password,()=>1000);
  let calls=0;
  const lab=new PdfOwnerReviewLab(sessions,{issueSynthetic(){calls++;throw Error('synthetic failure');}},()=>1000);
  try{
    const p=lab.prepareSynthetic(ref,digest,2000),t=await sessions.login(password);assert.ok(t);
    const r=lab.review(t,p.reviewId);
    assert.throws(()=>lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.throws(()=>lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.equal(calls,1);
  }finally{lab.close();}
});
