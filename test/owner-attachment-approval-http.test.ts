// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {request} from 'node:http';
import {once} from 'node:events';
import {OwnerSessions,OWNER_ORIGIN,ownerCookie} from '../src/owner-review-session.ts';
import {OWNER_CLIENT_HEADER} from '../src/owner-ingress.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {OwnerAttachmentApproval,readAttachmentApproval} from '../src/owner-attachment-approval.ts';
import {Outbox} from '../src/outbox.ts';
import {makeOwnerReviewHttp,type OwnerPdfDestinationApi} from '../src/owner-review-http.ts';
import type {CommercialPdfStorageFlow} from '../src/commercial-pdf-storage-flow.ts';
test('exact authenticated PDF email approval route publishes once, never sends',async()=>{
  const ledger=new Outbox(':memory:'),db=new DatabaseSync(':memory:'),now=100000;
  const sessions=new OwnerSessions(async()=>true,()=>now),plans=new OwnerReviewPlans(db,ledger.db);
  const token=await sessions.login('f'.repeat(64));assert.ok(token);
  const prepared=ledger.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'<script>synthetic</script>',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const draft=ledger.draft(prepared.id);
  const approval=new OwnerAttachmentApproval(db,sessions,async()=>draft,()=>now);
  const receipt={reviewId:'a'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000,attachmentStored:true,approvalCreated:false,sent:false};
  const p=await approval.begin(receipt,token);
  assert.throws(()=>plans.begin(draft.id,token,now));
  let published=0;
  const flow={previewStart(){throw Error('unused');},async start(){throw Error('unused');},async review(){throw Error('unused');},async decide(){throw Error('unused');},async store(){throw Error('unused');}} satisfies Pick<CommercialPdfStorageFlow,'previewStart'|'start'|'review'|'decide'|'store'>;
  const destination:OwnerPdfDestinationApi={async preview(){throw Error('unused');},async approve(){throw Error('unused');}};
  const server=makeOwnerReviewHttp(sessions,plans,()=>now,undefined,true,undefined,undefined,undefined,flow,destination,{
    plans:approval,async publish(raw){const a=readAttachmentApproval(db,raw,now);published++;return {id:a.request.draftId,digest:a.request.digest,expiresAt:a.expiresAt,approved:true,sent:false};}
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const owner={Cookie:ownerCookie(token).split(';')[0]},path='/owner/pdf-mail-review?planId='+p.planId,approve='/owner/pdf-mail-approve';
  const call=(path:string,fields?:Record<string,string>,headers:Record<string,string>={})=>{
    const addr=server.address();assert.ok(addr&&typeof addr!=='string');
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:addr.port,path,method:body===undefined?'GET':'POST',headers:{Host:new URL(OWNER_ORIGIN).host,[OWNER_CLIENT_HEADER]:'192.0.2.1',...(body===undefined?{}:{Origin:OWNER_ORIGIN,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content}));
      });req.on('error',reject);req.end(body);
    });
  };
  try{
    assert.equal((await call(path)).status,401);
    const page=await call(path,undefined,owner);assert.equal(page.status,200);assert.ok(page.body.includes(draft.to));assert.ok(page.body.includes(receipt.attachment.sha256));assert.ok(!page.body.includes('<script>synthetic</script>'));
    const m=page.body.match(/action="\/owner\/pdf-mail-approve"[^]*?name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);
    const fields={planId:p.planId,csrf:m[1]};
    assert.equal((await call(approve,fields,{...owner,Origin:'https://example.invalid'})).status,403);
    assert.equal((await call(approve,{...fields,extra:'1'},owner)).status,400);
    assert.equal(published,0);
    const result=await call(approve,fields,owner);assert.equal(result.status,200);assert.match(result.body,/Correo con PDF aprobado/);
    assert.equal((await call(approve,fields,owner)).status,409);
    assert.equal(published,1);assert.equal(ledger.receipt(draft.id).status,'prepared');
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();ledger.close();}
});
