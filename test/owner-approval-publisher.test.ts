// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,readdirSync,lstatSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {parsePublishRequest,readPublicationCandidate,writeExclusiveTextManifest} from '../src/owner-approval-publisher.ts';
import {reconcileOwnerApproval} from '../src/owner-approval-reconciliation.ts';
import {approvedPresentation} from '../src/reviewed-send.ts';
const now=1000000,session='a'.repeat(64);
function fixture(fn:(f:{box:Outbox;db:DatabaseSync;plans:OwnerReviewPlans;request:{planId:string;draftId:string;digest:string};dir:string})=>void){
  const box=new Outbox(':memory:'),db=new DatabaseSync(':memory:'),dir=mkdtempSync(join(tmpdir(),'mail-owner-test-'));
  try{
    const draft=box.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Fixture',body:'Exact message',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    const plans=new OwnerReviewPlans(db,box.db),p=plans.begin(draft.id,session,now);
    fn({box,db,plans,request:{planId:p.planId,draftId:p.draftId,digest:p.digest},dir});
  }finally{db.close();box.close();rmSync(dir,{recursive:true,force:true});}
}
test('approval request is exact canonical JSON with no attachment or path',()=>fixture(({request})=>{
  assert.deepEqual(parsePublishRequest(Buffer.from(JSON.stringify(request))),request);
  for(const raw of [JSON.stringify({...request,path:'/tmp/x'}),JSON.stringify({...request,attachment:{filename:'x.pdf'}}),JSON.stringify(request)+'\n','{"planId":"'+request.planId+'",'+JSON.stringify(request).slice(1),'x'.repeat(4097)])assert.throws(()=>parsePublishRequest(Buffer.from(raw)));
}));
test('pending and rejected plans cannot publish',()=>fixture(({box,db,plans,request})=>{
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+1));
  plans.decide({...request,decision:'reject'},session,now+1);
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+2));
  assert.equal(db.prepare('SELECT count(*) AS n FROM owner_review_approvals').get()?.n,0);
}));
test('consumed owner decision binds existing reviewed manifest, atomic exclusive file and no send',()=>fixture(({box,db,plans,request,dir})=>{
  const decision=plans.decide({...request,decision:'approve'},session,now+1);
  assert.equal(decision.state,'consumed');
  if(decision.state!=='consumed')throw Error('missing manifest');
  const manifest=readPublicationCandidate(db,box.db,request,now+2);
  assert.deepEqual(manifest,decision.manifest);
  const stat=lstatSync(dir),receipt=writeExclusiveTextManifest(dir,stat.uid,stat.gid,manifest);
  assert.equal(receipt.approved,true);assert.equal(receipt.sent,false);
  const path=join(dir,request.draftId+'.json'),bytes=readFileSync(path);
  assert.equal(lstatSync(path).mode&0o777,0o640);
  assert.deepEqual(JSON.parse(bytes.toString()),manifest);
  assert.equal(approvedPresentation(JSON.parse(bytes.toString()),box.draft(request.draftId),()=>{throw Error('no PDF');},now+3).html.includes('Exact message'),true);
  assert.throws(()=>writeExclusiveTextManifest(dir,stat.uid,stat.gid,manifest));
  assert.deepEqual(readFileSync(path),bytes);
  assert.deepEqual(readdirSync(dir),[request.draftId+'.json']);
  assert.equal(box.receipt(request.draftId).status,'prepared');
}));
test('wrong request, stale decision, altered expiry and suppressed recipient fail closed',()=>fixture(({box,db,plans,request})=>{
  plans.decide({...request,decision:'approve'},session,now+1);
  assert.throws(()=>readPublicationCandidate(db,box.db,{...request,digest:'b'.repeat(64)},now+2));
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now));
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+60001));
  db.prepare('UPDATE owner_review_approvals SET expires_at=?').run(now+9999999);
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+2));
  db.prepare('UPDATE owner_review_approvals SET expires_at=?').run(now+1+3600000);
  box.suppress('fixture@example.invalid','owner-block');
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+2));
}));
test('claimed draft cannot be published',()=>fixture(({box,db,plans,request})=>{
  plans.decide({...request,decision:'approve'},session,now+1);box.claim(request.draftId,request.digest);
  assert.throws(()=>readPublicationCandidate(db,box.db,request,now+2));
}));
test('existing attachment, symlink or manifest cannot be overwritten',()=>fixture(({box,db,plans,request,dir})=>{
  plans.decide({...request,decision:'approve'},session,now+1);
  const manifest=readPublicationCandidate(db,box.db,request,now+2),stat=lstatSync(dir),pdf=join(dir,request.draftId+'.pdf'),target=join(dir,request.draftId+'.json');
  writeFileSync(pdf,'old');assert.throws(()=>writeExclusiveTextManifest(dir,stat.uid,stat.gid,manifest));assert.equal(readFileSync(pdf,'utf8'),'old');
  rmSync(pdf);symlinkSync(join(dir,'missing'),target);
  assert.throws(()=>writeExclusiveTextManifest(dir,stat.uid,stat.gid,manifest));assert.equal(lstatSync(target).isSymbolicLink(),true);
  assert.throws(()=>writeExclusiveTextManifest(dir,stat.uid,stat.gid,{...manifest,attachment:{filename:'x.pdf',size:5,sha256:'c'.repeat(64)}}));
}));

test('reconciliation distinguishes missing, exact, expired and conflicting records without writes',()=>fixture(({box,db,plans,request,dir})=>{
  const stat=lstatSync(dir),check=(time=now+2)=>reconcileOwnerApproval(db,box.db,request,dir,stat.uid,stat.gid,time);
  assert.throws(()=>check());
  plans.decide({...request,decision:'approve'},session,now+1);
  assert.equal(check().manifest,'missing');assert.equal(check().retryAllowed,false);
  assert.deepEqual(readdirSync(dir),[]);
  const manifest=readPublicationCandidate(db,box.db,request,now+2);
  writeExclusiveTextManifest(dir,stat.uid,stat.gid,manifest);
  const path=join(dir,request.draftId+'.json'),bytes=readFileSync(path);
  assert.equal(check().manifest,'exact');assert.equal(check().draftState,'prepared');
  assert.equal(check(now+60002).manifest,'exact');
  assert.equal(check(now+3600002).expired,true);
  box.claim(request.draftId,request.digest);
  assert.equal(check().draftState,'terminal');assert.equal(check().retryAllowed,false);
  assert.deepEqual(readFileSync(path),bytes);
  assert.equal(db.prepare('SELECT state FROM owner_review_plans WHERE id=?').get(request.planId)?.state,'consumed');
  writeFileSync(path,JSON.stringify({...manifest,digest:'b'.repeat(64)}));
  assert.equal(check().manifest,'conflict');
  rmSync(path);symlinkSync(join(dir,'missing'),path);
  assert.equal(check().manifest,'conflict');
}));
test('reconciliation does not treat suppression or orphan PDF as authorization',()=>fixture(({box,db,plans,request,dir})=>{
  plans.decide({...request,decision:'approve'},session,now+1);
  const stat=lstatSync(dir);
  box.suppress('fixture@example.invalid','owner-block');
  writeFileSync(join(dir,request.draftId+'.pdf'),'old');
  const result=reconcileOwnerApproval(db,box.db,request,dir,stat.uid,stat.gid,now+2);
  assert.equal(result.manifest,'conflict');assert.equal(result.draftState,'unavailable');assert.equal(result.retryAllowed,false);
}));
