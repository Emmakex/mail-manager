// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {PdfOwnerPilot} from '../src/pdf-owner-pilot.ts';
import {parsePilotRequest} from '../src/pdf-pilot-protocol.ts';
test('one-shot pilot binds private permit and exact independent owner decision before dispatch',async()=>{
  const sessions=new OwnerSessions(async p=>p==='b'.repeat(64));
  const permit={pilotId:'a'.repeat(64),host:'fixture.example.com',address:'8.8.8.8',expectedSha256:'c'.repeat(64),expiresAt:Date.now()+60000};
  const reference={download_url:'https://fixture.example.com/a?sig=private',file_id:'private-id',mime_type:'application/pdf'};
  let calls=0;
  let reviewed=false;
  const pilot=new PdfOwnerPilot(sessions,{pilotId:permit.pilotId,expectedSha256:permit.expectedSha256,expiresAt:permit.expiresAt},async(raw)=>{
    calls++;const r=parsePilotRequest(raw,permit);assert.equal(r.download_url,reference.download_url);
    return {size:42,sha256:permit.expectedSha256,mime:'application/pdf',bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false};
  },undefined,()=>{if(!reviewed)throw Error('not reviewed');return permit;});
  try{
    const offered=pilot.offer(reference);assert.equal(offered.bytesRetrieved,false);
    assert.doesNotMatch(JSON.stringify(offered),/sig=private|private-id/);
    assert.throws(()=>pilot.offer(reference));
    await assert.rejects(pilot.decide('oauth','fake',offered.reviewId,'approve'));
    const token=await sessions.login('b'.repeat(64));assert.ok(token);
    assert.equal(offered.observedHostname,permit.host);
    assert.throws(()=>pilot.review(token,offered.reviewId));assert.equal(calls,0);
    reviewed=true;
    const plan=pilot.review(token,offered.reviewId);
    await assert.rejects(pilot.decide(token,plan.reject,offered.reviewId,'approve'));assert.equal(calls,0);
    const result=await pilot.decide(token,plan.approve,offered.reviewId,'approve');
    assert.equal(result.decision,'approve');assert.equal(calls,1);
    await assert.rejects(pilot.decide(token,plan.approve,offered.reviewId,'approve'));assert.equal(calls,1);
    assert.throws(()=>parsePilotRequest({pilotId:permit.pilotId,download_url:'https://other.example.com/a',host:permit.host,expectedSha256:permit.expectedSha256,expiresAt:permit.expiresAt,mime:'application/pdf'},permit));
  }finally{pilot.close();}
});

test('receipt recording precedes dispatch and verified state follows exact digest',async()=>{
  const sessions=new OwnerSessions(async()=>true);
  const permit={pilotId:'a'.repeat(64),host:'fixture.example.com',address:'8.8.8.8',expectedSha256:'c'.repeat(64),expiresAt:Date.now()+60000};
  const reference={download_url:'https://fixture.example.com/a?sig=private',file_id:'private-id',mime_type:'application/pdf'};
  const events:string[]=[];
  const writer={create(){events.push('pending');},transition(_id:string,state:string){events.push(state);}};
  const pilot=new PdfOwnerPilot(sessions,permit,async()=>{assert.deepEqual(events,['pending','started']);return {size:42,sha256:permit.expectedSha256,mime:'application/pdf',bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false};},undefined,undefined,undefined,writer);
  try{const p=pilot.offer(reference),token=await sessions.login('b'.repeat(64));const plan=pilot.review(token,p.reviewId);await pilot.decide(token,plan.approve,p.reviewId,'approve');assert.deepEqual(events,['pending','started','verified']);}finally{pilot.close();}
});
test('failed durable start prevents transfer and lost worker result remains uncertain',async()=>{
  for(const failStart of [true,false]){
    const sessions=new OwnerSessions(async()=>true);
    const permit={pilotId:'a'.repeat(64),host:'fixture.example.com',address:'8.8.8.8',expectedSha256:'c'.repeat(64),expiresAt:Date.now()+60000};
    const reference={download_url:'https://fixture.example.com/a?sig=private',file_id:'private-id',mime_type:'application/pdf'};
    const events:string[]=[];let calls=0;
    const writer={create(){events.push('pending');},transition(_id:string,state:string){if(failStart&&state==='started')throw Error('disk');events.push(state);}};
    const pilot=new PdfOwnerPilot(sessions,permit,async()=>{calls++;throw Error('worker');},undefined,undefined,undefined,writer);
    try{const p=pilot.offer(reference),token=await sessions.login('b'.repeat(64));const plan=pilot.review(token,p.reviewId);await assert.rejects(pilot.decide(token,plan.approve,p.reviewId,'approve'));assert.equal(calls,failStart?0:1);assert.deepEqual(events,failStart?['pending']:['pending','started','uncertain']);await assert.rejects(pilot.decide(token,plan.approve,p.reviewId,'approve'));assert.equal(calls,failStart?0:1);}finally{pilot.close();}
  }
});
