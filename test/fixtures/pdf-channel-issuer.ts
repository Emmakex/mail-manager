// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Hosted CI only; actual independent session and durable ledger, fixed synthetic fixture.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OwnerSessions} from '../../src/owner-review-session.ts';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from '../../src/pdf-epoch-fenced-lab.ts';
import {PdfOwnerReviewLab} from '../../src/pdf-owner-review-lab.ts';
import {requestSeparatedPdfFixture} from '../../src/pdf-separated-socket-lab.ts';
const socket=process.argv[2];
const root=mkdtempSync(join(tmpdir(),'pdf-channel-issuer-')),a=join(root,'anchor'),l=join(root,'ledger');
mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
const key=randomBytes(32),anchor=join(a,'anchor.sqlite');
initializePdfEpochAnchor(anchor,key);
const store=new EpochFencedPdfLab(anchor,join(l,'ledger.sqlite'),key);store.initializeFreshLedger();
const password=randomBytes(32).toString('hex'),sessions=new OwnerSessions(async p=>p===password);
const lab=new PdfOwnerReviewLab(sessions,store);
const fixture=Buffer.from('%PDF-1.7\nSynthetic owner fixture\n%%EOF\n');
const digest=createHash('sha256').update(fixture).digest('hex');
const ref={download_url:'https://fixture.example.test/a?sig=synthetic',file_id:'fixture-id',mime_type:'application/pdf'};
let calls=0;
const dispatch:Parameters<PdfOwnerReviewLab['inspectSeparatedSynthetic']>[2]=async(input,signal)=>{
  calls++;return requestSeparatedPdfFixture(socket,input,signal);
};
try{
  const p=lab.prepareSynthetic(ref,digest,Date.now()+60000);
  await assert.rejects(lab.inspectSeparatedSynthetic(p.reviewId,ref,dispatch));assert.equal(calls,0);
  const token=await sessions.login(password);assert.ok(token);
  const r=lab.review(token,p.reviewId);lab.decide(token,r.approve,p.reviewId,'approve');
  const result=await lab.inspectSeparatedSynthetic(p.reviewId,ref,dispatch);
  assert.equal(result.sha256,digest);assert.equal(result.size,fixture.length);assert.equal(result.sent,false);assert.equal(result.bytesRetrieved,false);
  await assert.rejects(lab.inspectSeparatedSynthetic(p.reviewId,ref,dispatch));assert.equal(calls,1);
  const q=lab.prepareSynthetic(ref,digest,Date.now()+60000),v=lab.review(token,q.reviewId);
  lab.decide(token,v.approve,q.reviewId,'approve');
  await assert.rejects(lab.inspectSeparatedSynthetic(q.reviewId,{...ref,file_id:'wrong'},dispatch));assert.equal(calls,1);
  console.log('PDF_CHANNEL_OWNER_LEDGER_SOCKET_OK');
}finally{lab.close();store.close();key.fill(0);rmSync(root,{recursive:true,force:true});}
