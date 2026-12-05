// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {approvedPresentation} from '../src/reviewed-send.ts';

const owner='a'.repeat(64),other='b'.repeat(64),now=1000000;
const input={brand:'iaempleado' as const,leadId:'LEAD-9999',to:'recipient@example.invalid',
  subject:'Synthetic owner review',body:'Hello <script>& test\n\nSignature',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'};
function fixture(run:(f:{box:Outbox;db:DatabaseSync;plans:OwnerReviewPlans;id:string;digest:string})=>void){
  const box=new Outbox(':memory:'),db=new DatabaseSync(':memory:');
  try{
    const d=box.prepare(input,'sender@example.invalid');
    const plans=new OwnerReviewPlans(db,box.db);
    run({box,db,plans,id:d.id,digest:d.digest});
  }finally{db.close();box.close();}
}
const action=(p:{planId:string;draftId:string;digest:string},decision:'approve'|'reject'='approve')=>({planId:p.planId,draftId:p.draftId,digest:p.digest,decision});
test('exact preview and manifest reuse existing reviewed presentation; no ledger mutation',()=>fixture(({box,plans,id})=>{
  const p=plans.begin(id,owner,now);
  assert.equal(p.from,'sender@example.invalid');assert.equal(p.to,input.to);assert.equal(p.body,input.body);
  assert.equal(p.attachment,null);assert.match(p.html,/&lt;script&gt;&amp;/);assert.doesNotMatch(p.html,/<script>/);
  const result=plans.decide(action(p),owner,now+1);
  assert.equal(result.state,'consumed');
  if(result.state!=='consumed')throw Error('missing manifest');
  assert.equal(result.manifest.expiresAt,now+1+3600000);
  assert.equal(approvedPresentation(result.manifest,box.draft(id),()=>{throw Error('no PDF');},now+2).html,p.html);
  assert.equal(box.receipt(id).status,'prepared');
  assert.throws(()=>plans.decide(action(p),owner,now+2));
  assert.throws(()=>plans.begin(id,owner,now+2));
}));
test('separate authenticated session, exact digest and strict decision required',()=>fixture(({plans,id})=>{
  const p=plans.begin(id,owner,now),a=action(p);
  assert.throws(()=>plans.preview(p.planId,other,now));
  assert.throws(()=>plans.decide(a,other,now));
  assert.throws(()=>plans.decide({...a,digest:'0'.repeat(64)},owner,now));
  assert.throws(()=>plans.decide({...a,draftId:'12345678-1234-4234-8234-123456789abc'},owner,now));
  assert.throws(()=>plans.decide({...a,to:'another@example.invalid'},owner,now));
  assert.throws(()=>plans.decide({...a,attachment:{filename:'file.pdf'}},owner,now));
  assert.equal(plans.preview(p.planId,owner,now).digest,p.digest);
}));
test('expiry and rejection never authorize; new review requires new explicit plan',()=>fixture(({box,plans,id})=>{
  const p=plans.begin(id,owner,now);
  assert.throws(()=>plans.begin(id,owner,now+1));
  assert.throws(()=>plans.decide(action(p),owner,p.expiresAt));
  const next=plans.begin(id,owner,p.expiresAt);
  assert.notEqual(next.planId,p.planId);
  assert.deepEqual(plans.decide(action(next,'reject'),owner,p.expiresAt+1),{state:'rejected'});
  assert.throws(()=>plans.decide(action(next),owner,p.expiresAt+2));
  assert.equal(box.receipt(id).status,'prepared');
}));
test('suppression after preview blocks decision',()=>fixture(({box,plans,id})=>{
  const p=plans.begin(id,owner,now);box.suppress(input.to,'owner-block');
  assert.throws(()=>plans.decide(action(p),owner,now+1));
  assert.equal(box.receipt(id).status,'prepared');
}));
test('already claimed draft cannot be approved or reviewed',()=>fixture(({box,plans,id,digest})=>{
  const p=plans.begin(id,owner,now);box.claim(id,digest);
  assert.throws(()=>plans.decide(action(p),owner,now+1));
  assert.throws(()=>plans.begin(id,owner,now+1));
  assert.equal(box.receipt(id).status,'sending');
}));
test('tampered ledger payload fails closed',()=>fixture(({box,plans,id})=>{
  const p=plans.begin(id,owner,now),draft=box.draft(id);
  box.db.prepare('UPDATE drafts SET payload=? WHERE id=?').run(JSON.stringify({...draft,body:'changed'}),id);
  assert.throws(()=>plans.preview(p.planId,owner,now+1));
  assert.throws(()=>plans.decide(action(p),owner,now+1));
}));
test('multiple workers share a single consumption gate',()=>fixture(({box,db,plans,id})=>{
  const second=new OwnerReviewPlans(db,box.db),p=plans.begin(id,owner,now);
  assert.equal(second.decide(action(p),owner,now+1).state,'consumed');
  assert.throws(()=>plans.decide(action(p),owner,now+2));
}));
