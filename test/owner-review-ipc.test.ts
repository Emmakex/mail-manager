// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import type {Socket} from 'node:net';
import {Outbox} from '../src/outbox.ts';
import {sha256,approvedPresentation} from '../src/reviewed-send.ts';
import {OwnerReviewLedger} from '../src/owner-review-ledger.ts';
import {ownerGrantBytes,GRANT_TTL_MS,MANIFEST_TTL_MS} from '../src/owner-review-grant.ts';
import {stageOwnerGrant} from '../src/owner-review-broker.ts';
import {encodeBrokerRequest,decodeBrokerRequest,parseBrokerReceipt,MAX_BROKER_RECEIPT} from '../src/owner-review-wire.ts';
import {submitPrivateReview} from '../src/owner-review-ipc.ts';
import {OwnerReviewController} from '../src/owner-review-controller.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {OwnerReviewAdapter,parseReviewForm} from '../src/owner-review-adapter.ts';

function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'mmipc-')),box=new Outbox(':memory:'),keys=generateKeyPairSync('ed25519');
 const now=1700000000000;
 const draft=box.draft(box.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',
 subject:'Synthetic approval',body:'Synthetic body',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
 const ledger=new OwnerReviewLedger(join(dir,'review.sqlite'));
 const socketPath=join(dir,'broker.sock');
 const grant={version:1,audience:'mail-manager-reviewed-broker',ownerSubject:'owner-test',nonce:randomUUID(),
 draftId:draft.id,draftDigest:draft.digest,reviewedAt:now,expiresAt:now+GRANT_TTL_MS,attachment:null};
 const signature=sign(null,ownerGrantBytes(grant),keys.privateKey).toString('base64url');
 return {dir,box,keys,now,draft,ledger,socketPath,grant,signature,opts:{socketPath,clock:()=>now+1},
 cleanup(){ledger.close();box.close();rmSync(dir,{recursive:true,force:true});}};
}
async function withBroker(path:string,handler:(bytes:Buffer,socket:Socket)=>void,run:()=>Promise<void>){
 const sockets=new Set<Socket>();
 const server=createServer({allowHalfOpen:true},socket=>{
  sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
  const chunks:Buffer[]=[];socket.on('data',(b:Buffer)=>chunks.push(b));
  socket.on('end',()=>{try{handler(Buffer.concat(chunks),socket);}catch{socket.destroy();}});
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(path,resolve);});
 try{await run();}finally{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
for(const withPdf of [false,true])test('owner session to controller to Unix socket to durable broker, PDF='+withPdf,async()=>{
 const f=fixture();try{
 let publications=0;
 const pdf=withPdf?Buffer.from('%PDF-1.4\nsynthetic test\n%%EOF'):Buffer.alloc(0);
 const attachment=withPdf?{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)}:null;
 const controller=new OwnerReviewController({origin:'https://owner.example.invalid',expectedOwner:'owner-test',signingKey:f.keys.privateKey,outbox:f.box.db,clock:()=>f.now});
 const sessions=new OwnerSessions('owner-test',id=>controller.revoke(id),()=>f.now);
 const {cookie}=sessions.issue({subject:'owner-test',authenticatedAt:f.now,expiresAt:f.now+600000});
 const header=cookie.split(';')[0];
 const adapter=new OwnerReviewAdapter(controller,sessions,(g,s,p)=>submitPrivateReview(g,s,p,f.opts));
 await withBroker(f.socketPath,(raw,socket)=>{
  const input=decodeBrokerRequest(raw);
  const receipt=stageOwnerGrant(input.grant,input.signature,input.pdf,{outbox:f.box.db,ledger:f.ledger,
    publicKey:f.keys.publicKey,expectedOwner:'owner-test',clock:()=>f.now+1,publish:(approval,bytes)=>{
     publications++;assert.deepEqual(bytes,pdf);assert.deepEqual(approvedPresentation(approval,f.draft,()=>bytes,f.now+1).attachment?.content,withPdf?pdf:undefined);
    }});
  socket.end(JSON.stringify({state:receipt.state,draftId:receipt.draftId,draftDigest:receipt.draftDigest,expiresAt:receipt.expiresAt}));
 },async()=>{
  assert.throws(()=>adapter.open('fake',f.draft.id,attachment,pdf));
  const review=adapter.open(header,f.draft.id,attachment,pdf);
  const csrf=review.html.match(/name="csrf" value="([^"]+)"/)?.[1];assert.ok(csrf);
  const request={method:'POST',origin:'https://owner.example.invalid',action:'approve' as const,contentType:'application/x-www-form-urlencoded',body:Buffer.from('csrf='+csrf+'&confirm=yes')};
  if(withPdf){await assert.rejects(adapter.decide(header,review.reviewId,request),/document/);assert.deepEqual(adapter.document(header,review.reviewId).bytes,pdf);}
  await assert.rejects(adapter.decide(header,review.reviewId,{...request,origin:'https://other.invalid'}));
  const result=await adapter.decide(header,review.reviewId,request);
  assert.deepEqual(result,{state:'staged',draftId:f.draft.id,expiresAt:f.now+MANIFEST_TTL_MS});
  assert.equal(publications,1);assert.equal(f.box.receipt(f.draft.id).status,'prepared');
  await assert.rejects(adapter.decide(header,review.reviewId,request));
  assert.equal(publications,1);
 });
 }finally{f.cleanup();}
});
test('private IPC rejects truncated, mismatched and oversized receipts; never reconnects',async()=>{
 for(const bad of ['{','mismatch','x'.repeat(MAX_BROKER_RECEIPT+1)]){
  const f=fixture();try{let calls=0;
  await withBroker(f.socketPath,(_,socket)=>{
   calls++;socket.end(bad==='mismatch'?JSON.stringify({state:'staged',draftId:randomUUID(),draftDigest:f.grant.draftDigest,expiresAt:f.now+MANIFEST_TTL_MS}):bad);
  },async()=>{await assert.rejects(submitPrivateReview(f.grant,f.signature,Buffer.alloc(0),f.opts),/reconcile/);assert.equal(calls,1);});
  }finally{f.cleanup();}
 }
});
test('absolute deadline on stalled broker gives uncertain result without reconnecting',async()=>{
 const f=fixture();try{let calls=0;
 await withBroker(f.socketPath,()=>{calls++;},async()=>{
  await assert.rejects(submitPrivateReview(f.grant,f.signature,Buffer.alloc(0),{...f.opts,timeoutMs:100}),/reconcile/);
  assert.equal(calls,1);
 });
 }finally{f.cleanup();}
});
test('wire rejects unexpected or noncanonical bytes, extra fields and mismatched expiration',()=>{
 const f=fixture();try{
 const wire=encodeBrokerRequest(f.grant,f.signature,Buffer.alloc(0));assert.equal(decodeBrokerRequest(wire).pdf.length,0);
 assert.throws(()=>encodeBrokerRequest(f.grant,f.signature,Buffer.from('unexpected')));
 const obj=JSON.parse(wire.toString());
 assert.throws(()=>decodeBrokerRequest(Buffer.from(JSON.stringify({...obj,command:'test'}))));
 assert.throws(()=>decodeBrokerRequest(Buffer.from(JSON.stringify({...obj,pdf:'YQ'}))),/Noncanonical/);
 assert.throws(()=>parseBrokerReceipt(Buffer.from(JSON.stringify({state:'staged',draftId:f.draft.id,draftDigest:f.draft.digest,expiresAt:f.now+1})),f.grant,f.now));
 }finally{f.cleanup();}
});
test('owner login rotates session and revokes reviews, duplicate cookies and forged session denied',()=>{
 const f=fixture();try{
 const revoked:string[]=[];let now=f.now;
 const sessions=new OwnerSessions('owner-test',id=>revoked.push(id),()=>now);
 const identity={subject:'owner-test',authenticatedAt:now-600000,expiresAt:now+900000};
 assert.throws(()=>sessions.issue({...identity,subject:'other'}));
 const first=sessions.issue(identity).cookie.split(';')[0];
 assert.equal(sessions.resolve(first).authenticatedAt,identity.authenticatedAt);
 assert.throws(()=>sessions.resolve(first+'; '+first));
 const second=sessions.issue(identity).cookie.split(';')[0];
 assert.throws(()=>sessions.resolve(first));assert.equal(revoked.length,1);
 assert.match(sessions.revoke(second),/Max-Age=0/);assert.throws(()=>sessions.resolve(second));
 const third=sessions.issue(identity).cookie.split(';')[0];now+=900000;
 assert.throws(()=>sessions.resolve(third));assert.equal(revoked.length,3);
 }finally{f.cleanup();}
});
test('bounded forms reject duplicate fields, arbitrary values and malformed escapes',()=>{
 const ct='application/x-www-form-urlencoded';
 assert.equal(parseReviewForm(ct,Buffer.from('csrf=abc&confirm=yes')).confirm,'yes');
 for(const raw of ['csrf=a&csrf=b','csrf=a&to=other','csrf=%ZZ','csrf='+('x'.repeat(1024))])
  assert.throws(()=>parseReviewForm(ct,Buffer.from(raw)));
 assert.throws(()=>parseReviewForm('application/json',Buffer.from('{}')));
});
