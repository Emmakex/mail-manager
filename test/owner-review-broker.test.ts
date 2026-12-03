// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Outbox} from '../src/outbox.ts';
import {sha256,approvedPresentation} from '../src/reviewed-send.ts';
import type {ReviewedApproval} from '../src/reviewed-send.ts';
import {ownerGrantBytes,GRANT_TTL_MS} from '../src/owner-review-grant.ts';
import {OwnerReviewLedger} from '../src/owner-review-ledger.ts';
import {stageOwnerGrant} from '../src/owner-review-broker.ts';

function fixture(withPdf=false){
 const dir=mkdtempSync(join(tmpdir(),'owner-broker-test-'));const box=new Outbox(':memory:');
 const draft=box.draft(box.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',
 subject:'Synthetic approval',body:'Synthetic body',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
 const keys=generateKeyPairSync('ed25519');const now=1700000000000;
 const pdf=withPdf?Buffer.from('%PDF-1.4\nsynthetic\n%%EOF'):Buffer.alloc(0);
 const grant={version:1,audience:'mail-manager-reviewed-broker',ownerSubject:'owner-test',nonce:randomUUID(),
 draftId:draft.id,draftDigest:draft.digest,reviewedAt:now,expiresAt:now+GRANT_TTL_MS,
 attachment:withPdf?{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)}:null};
 const signature=sign(null,ownerGrantBytes(grant),keys.privateKey).toString('base64url');
 const ledger=new OwnerReviewLedger(join(dir,'reviews.sqlite'));
 const publications:{approval:ReviewedApproval;pdf:Buffer}[]=[];
 const opts={outbox:box.db,ledger,publicKey:keys.publicKey,expectedOwner:'owner-test',clock:()=>now+1,
 publish:(approval:ReviewedApproval,bytes:Buffer)=>{publications.push({approval,pdf:Buffer.from(bytes)});}};
 return {box,draft,pdf,grant,signature,ledger,publications,opts,now,close(){ledger.close();box.close();rmSync(dir,{recursive:true,force:true});}};
}
for(const pdf of [false,true])test('broker stages exactly once with attachment='+pdf,()=>{
 const f=fixture(pdf);try{
 const r=stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts);
 assert.equal(r.state,'staged');assert.equal(f.publications.length,1);
 const p=f.publications[0];assert.deepEqual(p.pdf,f.pdf);
 assert.deepEqual(approvedPresentation(p.approval,f.draft,()=>p.pdf,f.now+1).attachment?.content,pdf?f.pdf:undefined);
 assert.equal(f.box.receipt(f.draft.id).status,'prepared');
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts),/already reserved/);
 assert.equal(f.publications.length,1);
 }finally{f.close();}
});
test('invalid signature and blocked recipient do not publish or reserve',()=>{
 const f=fixture();try{
 assert.throws(()=>stageOwnerGrant(f.grant,'bad',f.pdf,f.opts));
 f.box.suppress(f.draft.to,'owner-block');
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts),/blocked/);
 assert.equal(f.publications.length,0);assert.equal(f.ledger.status(f.draft.id),null);
 }finally{f.close();}
});
test('expired after reservation fails closed; no retry or grant replacement',()=>{
 const f=fixture();try{
 let i=0;
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,{...f.opts,clock:()=>i++===0?f.now+1:f.grant.expiresAt}),/expired/);
 assert.equal(f.publications.length,0);assert.equal(f.ledger.status(f.draft.id)?.state,'reserved');
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts),/already reserved/);
 }finally{f.close();}
});
test('suppression added after reservation prevents publication',()=>{
 const f=fixture();try{
 let i=0;
 // Introduce suppression during the return from a committed reservation.
 const reserve=f.ledger.reserve.bind(f.ledger);
 f.ledger.reserve=(...args:Parameters<OwnerReviewLedger['reserve']>)=>{
 const value=reserve(...args);if(i++===0)f.box.suppress(f.draft.to,'owner-block');return value;};
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts),/blocked before publication/);
 assert.equal(f.publications.length,0);assert.equal(f.ledger.status(f.draft.id)?.state,'reserved');
 }finally{f.close();}
});
test('publication failure retains durable reservation; receipt remains prepared',()=>{
 const f=fixture();try{
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,{...f.opts,publish:()=>{throw Error('synthetic I/O failure');}}),/I\/O failure/);
 assert.equal(f.ledger.status(f.draft.id)?.state,'reserved');
 assert.throws(()=>stageOwnerGrant(f.grant,f.signature,f.pdf,f.opts),/already reserved/);
 assert.equal(f.box.receipt(f.draft.id).status,'prepared');
 }finally{f.close();}
});
