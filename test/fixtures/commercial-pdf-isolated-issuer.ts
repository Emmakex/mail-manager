// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OwnerSessions} from '../../src/owner-review-session.ts';
import {CommercialPdfConsent} from '../../src/commercial-pdf-consent.ts';
import {CommercialPdfDynamicFlow} from '../../src/commercial-pdf-dynamic-flow.ts';
import {exchangeCommercialStorage} from '../../src/commercial-pdf-storage-channel.ts';
import {draft,key,reference,reviewId,binding} from './commercial-pdf-isolated-common.ts';
const socket=process.argv[2];assert.match(socket,/^\/run\/mail-commercial-ci\.[a-zA-Z0-9]+\/worker\.sock$/);
const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true),token=await sessions.login('d'.repeat(64));assert.ok(token);
const read=async(id:string)=>{assert.equal(id,draft.id);return draft;};
const now=Date.now(),b=binding(now+120000),policy={purpose:'commercial-pdf-storage-policy-v1',binding:b,host:'example.com',address:'8.8.8.8',expiresAt:now+60000};
let calls=0,burns=0;
const flow=new CommercialPdfDynamicFlow(policy,new CommercialPdfConsent(db,sessions,read),sessions,key,(r,active)=>{calls++;return exchangeCommercialStorage(socket,r,active);},()=>{burns++;});
try{
  const offer=flow.offer({draftId:draft.id,draftDigest:draft.digest,pdf:{download_url:reference,file_id:'synthetic',mime_type:'application/pdf',file_name:'fixture.pdf'}});
  assert.equal(offer.attachmentStored,false);assert.equal(burns,1);
  await assert.rejects(flow.store(reviewId,token));assert.equal(calls,0);
  const start=flow.previewStart(reviewId,token);await flow.start(reviewId,token,start.csrf);
  const review=await flow.review(reviewId,token);await flow.decide(reviewId,token,review.approve,'approve');
  const result=await flow.store(reviewId,token);
  assert.equal(result.attachmentStored,true);assert.equal(result.approvalCreated,false);assert.equal(result.sent,false);assert.deepEqual(result.attachment,b.attachment);
  await assert.rejects(flow.store(reviewId,token));assert.equal(calls,1);
  console.log('COMMERCIAL_ISOLATED_OWNER_CONSENT_SOCKET_OK');
}finally{flow.close();key.fill(0);db.close();}
