// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from '../src/pdf-epoch-fenced-lab.ts';
import {PdfOwnerReviewLab} from '../src/pdf-owner-review-lab.ts';
import type {PdfTransport} from '../src/chatgpt-pdf-download.ts';
const fixture=Buffer.from('%PDF-1.7\nSynthetic owner fixture\n%%EOF\n');
const password='a'.repeat(64),digest=createHash('sha256').update(fixture).digest('hex');
function response(onRead=()=>{}){
  return {status:200,headers:{'content-type':'application/pdf'},body:(async function*(){onRead();yield fixture;})()};
}
const ref={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',mime_type:'application/pdf'};
const deny=/^Error: PDF owner laboratory review rejected\.$/;
function setup(start=1000){
  let now=start;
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
    assert.ok(!('nonce' in result)&&!('binding' in result));
    assert.equal((await f.lab.inspect(result.reviewId,ref,response())).syntheticIntegrityVerified,true);
    assert.throws(()=>f.lab.decide(token,r.approve,p.reviewId,'approve'),deny);
    await assert.rejects(f.lab.inspect(result.reviewId,ref,response()),deny);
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
  const lab=new PdfOwnerReviewLab(sessions,{issueSynthetic(){calls++;throw Error('synthetic failure');},consumeSynthetic(){throw Error('unexpected consume');}},()=>1000);
  try{
    const p=lab.prepareSynthetic(ref,digest,2000),t=await sessions.login(password);assert.ok(t);
    const r=lab.review(t,p.reviewId);
    assert.throws(()=>lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.throws(()=>lab.decide(t,r.approve,p.reviewId,'approve'),deny);
    assert.equal(calls,1);
  }finally{lab.close();}
});

async function approved(f:ReturnType<typeof setup>){
  const p=f.prepare(),token=await f.sessions.login(password);assert.ok(token);
  const r=f.lab.review(token,p.reviewId),result=f.lab.decide(token,r.approve,p.reviewId,'approve');
  assert.equal(result.decision,'approve');
  return {id:p.reviewId,token};
}
test('logout after approval prevents any synthetic read',async()=>{
  const f=setup();try{
    const p=await approved(f);
    const c=f.sessions.issue(p.token,{purpose:'logout'});assert.equal(f.sessions.logout(p.token,c),true);
    let reads=0;
    await assert.rejects(f.lab.inspect(p.id,ref,response(()=>reads++)),deny);
    assert.equal(reads,0);
    await assert.rejects(f.lab.inspect(p.id,ref,response(()=>reads++)),deny);
    assert.equal(reads,0);
  }finally{f.cleanup();}
});
test('new login after approval invalidates old private handoff',async()=>{
  const f=setup();try{
    const p=await approved(f);assert.ok(await f.sessions.login(password));
    let reads=0;await assert.rejects(f.lab.inspect(p.id,ref,response(()=>reads++)),deny);assert.equal(reads,0);
  }finally{f.cleanup();}
});
test('logout during synthetic read suppresses successful result and retry',async()=>{
  const f=setup();try{
    const p=await approved(f);
    const c=f.sessions.issue(p.token,{purpose:'logout'});
    await assert.rejects(f.lab.inspect(p.id,ref,response(()=>{assert.equal(f.sessions.logout(p.token,c),true);})),deny);
    await assert.rejects(f.lab.inspect(p.id,ref,response()),deny);
  }finally{f.cleanup();}
});
test('new review invalidates prior issued handoff and concurrent requests read only once',async()=>{
  const f=setup();try{
    const old=await approved(f),next=f.prepare();
    let reads=0;await assert.rejects(f.lab.inspect(old.id,ref,response(()=>reads++)),deny);
    const r=f.lab.review(old.token,next.reviewId);
    f.lab.decide(old.token,r.approve,next.reviewId,'approve');
    const results=await Promise.allSettled(Array.from({length:4},()=>f.lab.inspect(next.reviewId,ref,response(()=>reads++))));
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(reads,1);
  }finally{f.cleanup();}
});
test('session deadline caps permit even when requested review ends later',async()=>{
  const f=setup();try{
    const t=await f.sessions.login(password);assert.ok(t);
    f.advance(590000);
    const p=f.lab.prepareSynthetic(ref,digest,700000),r=f.lab.review(t,p.reviewId);
    const a=f.lab.decide(t,r.approve,p.reviewId,'approve');
    assert.equal(a.decision,'approve');
    if(a.decision!=='approve')throw Error('unexpected denial');
    assert.equal(a.expiresAt,601000);
    f.advance(10000);let reads=0;
    await assert.rejects(f.lab.inspect(p.reviewId,ref,response(()=>reads++)),deny);assert.equal(reads,0);
  }finally{f.cleanup();}
});

test('transport factory starts only after owner authorization and bound reference consumption',async()=>{
  const f=setup();try{
    let starts=0;const factory=async(_signal:AbortSignal)=>{starts++;return response();};
    const p=f.prepare();
    await assert.rejects(f.lab.inspect(p.reviewId,ref,factory),deny);
    assert.equal(starts,0);
    const t=await f.sessions.login(password);assert.ok(t);
    const r=f.lab.review(t,p.reviewId);f.lab.decide(t,r.approve,p.reviewId,'approve');
    await assert.rejects(f.lab.inspect(p.reviewId,{...ref,file_id:'wrong'},factory),deny);
    await assert.rejects(f.lab.inspect(p.reviewId,ref,factory),deny);
    assert.equal(starts,0);
  }finally{f.cleanup();}
});
test('revocation cancels a cooperative pending transport before response',async()=>{
  const f=setup();try{
    const p=await approved(f);let started=false,aborted=false;
    const c=f.sessions.issue(p.token,{purpose:'logout'});
    const pending=f.lab.inspect(p.id,ref,signal=>new Promise((_resolve,reject)=>{
      started=true;
      signal.addEventListener('abort',()=>{aborted=true;reject(Error('synthetic abort'));},{once:true});
    }));
    assert.equal(started,true);
    assert.equal(f.sessions.logout(p.token,c),true);
    await assert.rejects(pending,deny);assert.equal(aborted,true);
    await assert.rejects(f.lab.inspect(p.id,ref,response()),deny);
  }finally{f.cleanup();}
});
test('expiry aborts a cooperative pending transport',async()=>{
  const f=setup();try{
    const p=await approved(f);let aborted=false;
    const pending=f.lab.inspect(p.id,ref,signal=>new Promise((_resolve,reject)=>{
      signal.addEventListener('abort',()=>{aborted=true;reject(Error('synthetic abort'));},{once:true});
    }));
    f.advance(1000);
    await assert.rejects(pending,deny);assert.equal(aborted,true);
  }finally{f.cleanup();}
});
test('transport factory error consumes permission with no retry',async()=>{
  const f=setup();try{
    const p=await approved(f);let starts=0;
    const factory=async()=>{starts++;throw Error('synthetic transport failure');};
    await assert.rejects(f.lab.inspect(p.id,ref,factory),deny);
    await assert.rejects(f.lab.inspect(p.id,ref,factory),deny);
    assert.equal(starts,1);
  }finally{f.cleanup();}
});

function pinned(body=response()){
  const calls={dns:0,open:0,close:0};
  const transport:PdfTransport={
    async resolve4(host){assert.equal(host,'fixture.example.test');calls.dns++;return ['8.8.8.8'];},
    async open(target){calls.open++;assert.deepEqual(target,{address:'8.8.8.8',host:'fixture.example.test',path:'/a?sig=synthetic-secret'});return {reply:body,close(){calls.close++;}};}
  };
  return {calls,transport};
}
test('owner decision reaches pinned synthetic transport exactly once with redacted digest',async()=>{
  const f=setup();try{
    const p=await approved(f),t=pinned();
    const r=await f.lab.inspectPinnedSynthetic(p.id,ref,t.transport);
    assert.deepEqual(r,{syntheticIntegrityVerified:true,size:fixture.length,sha256:digest,mime:'application/pdf',destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});
    assert.deepEqual(t.calls,{dns:1,open:1,close:1});
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.id,ref,t.transport),deny);
    assert.deepEqual(t.calls,{dns:1,open:1,close:1});
  }finally{f.cleanup();}
});
test('pinned transport cannot resolve DNS without exact reviewed reference',async()=>{
  const f=setup();try{
    const t=pinned(),p=f.prepare();
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.reviewId,ref,t.transport),deny);
    const token=await f.sessions.login(password);assert.ok(token);
    const r=f.lab.review(token,p.reviewId);f.lab.decide(token,r.approve,p.reviewId,'approve');
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.reviewId,{...ref,file_id:'wrong'},t.transport),deny);
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.reviewId,ref,t.transport),deny);
    assert.deepEqual(t.calls,{dns:0,open:0,close:0});
  }finally{f.cleanup();}
});
test('owner logout aborts pending pinned DNS and prevents HTTPS',async()=>{
  const f=setup();try{
    const p=await approved(f),t=pinned();
    let ready:()=>void=()=>{};const started=new Promise<void>(r=>{ready=r;});
    let aborted=false;
    const transport:PdfTransport={...t.transport,resolve4(_host,signal){
      return new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true});ready();});
    }};
    const pending=f.lab.inspectPinnedSynthetic(p.id,ref,transport);
    await started;
    const c=f.sessions.issue(p.token,{purpose:'logout'});assert.equal(f.sessions.logout(p.token,c),true);
    await assert.rejects(pending,deny);assert.equal(aborted,true);assert.equal(t.calls.open,0);
  }finally{f.cleanup();}
});
test('owner reviewed digest mismatch cannot produce receipt or retry',async()=>{
  const f=setup();try{
    const p=f.lab.prepareSynthetic(ref,'a'.repeat(64),2000),token=await f.sessions.login(password);assert.ok(token);
    const r=f.lab.review(token,p.reviewId);f.lab.decide(token,r.approve,p.reviewId,'approve');
    const t=pinned();
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.reviewId,ref,t.transport),deny);
    await assert.rejects(f.lab.inspectPinnedSynthetic(p.reviewId,ref,t.transport),deny);
    assert.deepEqual(t.calls,{dns:1,open:1,close:1});
  }finally{f.cleanup();}
});

async function approvedSeparated(f:ReturnType<typeof setup>,expected=digest){
  const p=f.lab.prepareSynthetic(ref,expected,Date.now()+60000),token=await f.sessions.login(password);assert.ok(token);
  const r=f.lab.review(token,p.reviewId);f.lab.decide(token,r.approve,p.reviewId,'approve');
  return {id:p.reviewId,token};
}
test('fixed separated worker processes one owner-authorized fixture without returning credentials',async()=>{
  const f=setup(Date.now());try{
    const p=await approvedSeparated(f),r=await f.lab.inspectSeparatedSynthetic(p.id,ref);
    assert.deepEqual(r,{syntheticIntegrityVerified:true,size:fixture.length,sha256:digest,mime:'application/pdf',destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});
    await assert.rejects(f.lab.inspectSeparatedSynthetic(p.id,ref),deny);
  }finally{f.cleanup();}
});
test('separated worker rejects wrong reference and logged-out owner',async()=>{
  const f=setup(Date.now());try{
    const p=await approvedSeparated(f);
    await assert.rejects(f.lab.inspectSeparatedSynthetic(p.id,{...ref,file_id:'wrong'}),deny);
    await assert.rejects(f.lab.inspectSeparatedSynthetic(p.id,ref),deny);
    const q=await approvedSeparated(f),c=f.sessions.issue(q.token,{purpose:'logout'});
    assert.equal(f.sessions.logout(q.token,c),true);
    await assert.rejects(f.lab.inspectSeparatedSynthetic(q.id,ref),deny);
  }finally{f.cleanup();}
});
test('separated worker digest mismatch is terminal',async()=>{
  const f=setup(Date.now());try{
    const p=await approvedSeparated(f,'a'.repeat(64));
    await assert.rejects(f.lab.inspectSeparatedSynthetic(p.id,ref),deny);
    await assert.rejects(f.lab.inspectSeparatedSynthetic(p.id,ref),deny);
  }finally{f.cleanup();}
});
