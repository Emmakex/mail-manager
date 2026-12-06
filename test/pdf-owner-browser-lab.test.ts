// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Actual loopback HTTP browser boundary with the existing owner sessions and laboratory ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {Outbox} from '../src/outbox.ts';
import {OwnerSessions,OWNER_ORIGIN,makeOwnerVerifier,verifyOwnerPassword} from '../src/owner-review-session.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from '../src/pdf-epoch-fenced-lab.ts';
import {PdfOwnerReviewLab} from '../src/pdf-owner-review-lab.ts';
import {PdfOwnerPilot} from '../src/pdf-owner-pilot.ts';
const secret='a'.repeat(64),origin=OWNER_ORIGIN,host=new URL(origin).host;
const fixture=Buffer.from('%PDF-1.7\nSynthetic owner fixture\n%%EOF\n');
const digest=createHash('sha256').update(fixture).digest('hex');
const ref={download_url:'https://fixture.example.test/a?sig=private-test-reference',file_id:'private-file-id',mime_type:'application/pdf'};
const csrf=(html:string,action:string)=>{const fragment=html.split('action="'+action+'"')[1]?.split('</form>')[0];const match=fragment?.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(match);return match[1];};
async function setup(enabled=true,real=false){
  const root=mkdtempSync(join(tmpdir(),'pdf-browser-lab-')),a=join(root,'anchor'),l=join(root,'ledger');
  mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
  const key=randomBytes(32),anchor=join(a,'anchor.sqlite');
  initializePdfEpochAnchor(anchor,key);
  const store=new EpochFencedPdfLab(anchor,join(l,'ledger.sqlite'),key);store.initializeFreshLedger();
  const verifier=await makeOwnerVerifier(secret),sessions=new OwnerSessions(p=>verifyOwnerPassword(verifier,p));
  const lab=new PdfOwnerReviewLab(sessions,store),outbox=new Outbox(':memory:'),db=new DatabaseSync(':memory:');
  const plans=new OwnerReviewPlans(db,outbox.db);
  const permit={pilotId:'a'.repeat(64),host:'fixture.example.com',address:'8.8.8.8',expectedSha256:digest,expiresAt:Date.now()+60000};
  let calls=0;
  const pilot=real?new PdfOwnerPilot(sessions,permit,async()=>{calls++;return {size:fixture.length,sha256:digest,mime:'application/pdf',bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false};}):undefined;
  const server=makeOwnerReviewHttp(sessions,plans,Date.now,undefined,false,enabled&&!real?lab:undefined,pilot).listen(0,'127.0.0.1');
  await once(server,'listening');const addr=server.address();assert.ok(addr&&typeof addr!=='string');const port=addr.port;
  function call(path:string,fields?:Record<string,string>,headers:Record<string,string>={}){
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;cookies:string[];location:string|undefined}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',headers:{Host:host,...(body===undefined?{}:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,cookies:res.headers['set-cookie']??[],location:res.headers.location}));
      });req.on('error',reject);req.end(body);
    });
  }
  async function login(reviewId:string){
    const path='/owner/pdf-review?reviewId='+reviewId;
    const r=await call(path);assert.equal(r.status,200);
    assert.doesNotMatch(r.body,/fixture\.example\.test|private-test-reference|private-file-id/);
    const data={reviewId,csrf:csrf(r.body,'/owner/pdf-login'),password:secret},pre=r.cookies[0].split(';')[0];
    assert.equal((await call('/owner/pdf-login',data,{Origin:'https://foreign.invalid',Cookie:pre})).status,403);
    const accepted=await call('/owner/pdf-login',data,{Cookie:pre});assert.equal(accepted.status,303);assert.equal(accepted.location,path);
    assert.match(accepted.cookies[0],/Secure; HttpOnly; SameSite=Strict/);
    const cookie=accepted.cookies[0].split(';')[0];
    const review=await call(path,undefined,{Cookie:cookie});assert.equal(review.status,200);
    return {cookie,review:review.body};
  }
  return {lab,pilot,calls:()=>calls,call,login,prepare:()=>lab.prepareSynthetic(ref,digest,Date.now()+60000),
    close:async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));pilot?.close();lab.close();store.close();key.fill(0);db.close();outbox.close();rmSync(root,{recursive:true,force:true});}};
}
test('PDF browser routes are absent when no adapter is supplied',async()=>{
  const f=await setup(false);try{
    const p=f.prepare();assert.equal((await f.call('/owner/pdf-review?reviewId='+p.reviewId)).status,404);
    assert.equal((await f.call('/owner/pdf-login',{reviewId:p.reviewId,csrf:'a'.repeat(64),password:secret})).status,404);
  }finally{await f.close();}
});
test('independent browser password and exact PDF decision permit one synthetic inspection',async()=>{
  const f=await setup();try{
    const p=f.prepare(),path='/owner/pdf-review?reviewId='+p.reviewId;
    assert.equal((await f.call(path,undefined,{Authorization:'Bearer fixture'})).status,403);
    const owner=await f.login(p.reviewId),headers={Cookie:owner.cookie};
    assert.match(owner.review,/fixture\.example\.test/);assert.match(owner.review,new RegExp(digest));
    assert.doesNotMatch(owner.review,/private-test-reference|private-file-id/);
    const fields={reviewId:p.reviewId,csrf:csrf(owner.review,'/owner/pdf-approve')};
    assert.equal((await f.call('/owner/pdf-reject',fields,headers)).status,403);
    assert.equal((await f.call('/owner/pdf-approve',{...fields,reviewId:'0'.repeat(64)},headers)).status,403);
    assert.equal((await f.call('/owner/pdf-approve',fields,headers)).status,200);
    assert.equal((await f.call('/owner/pdf-approve',fields,headers)).status,403);
    const r=await f.lab.inspect(p.reviewId,ref,{status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture;})()});
    assert.equal(r.sha256,digest);assert.equal(r.sent,false);assert.equal(r.bytesRetrieved,false);
  }finally{await f.close();}
});
test('browser rejection cannot be converted into a synthetic approval',async()=>{
  const f=await setup();try{
    const p=f.prepare(),owner=await f.login(p.reviewId),headers={Cookie:owner.cookie};
    const reject={reviewId:p.reviewId,csrf:csrf(owner.review,'/owner/pdf-reject')},approve={reviewId:p.reviewId,csrf:csrf(owner.review,'/owner/pdf-approve')};
    assert.equal((await f.call('/owner/pdf-reject',reject,headers)).status,200);
    assert.equal((await f.call('/owner/pdf-approve',approve,headers)).status,403);
    await assert.rejects(f.lab.inspect(p.reviewId,ref,{status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture;})()}));
  }finally{await f.close();}
});

test('real PDF review normalizes ChatGPT link and supports explicit reauthentication without reusing approval',async()=>{
  const f=await setup(true,true);try{
    const p=f.pilot!.offer({...ref,download_url:'https://fixture.example.com/a?sig=private-test-reference'});
    const path=p.reviewPath;
    const tracked=await f.call(path+'&utm_source=chatgpt.com');
    assert.equal(tracked.status,303);assert.equal(tracked.location,path);
    assert.equal((await f.call(path+'&utm_source=other')).status,400);
    assert.equal((await f.call(path+'&utm_source=chatgpt.com&utm_source=chatgpt.com')).status,400);
    assert.equal((await f.call(path+'&extra=1')).status,400);
    assert.equal((await f.call(path+'&reauth=2')).status,400);
    const stale='__Host-mail-owner='+'b'.repeat(64);
    const login=await f.call(path,undefined,{Cookie:stale});
    assert.equal(login.status,200);assert.match(login.body,/Acceder a la revisión/);
    const data={reviewId:p.reviewId,csrf:csrf(login.body,'/owner/login'),password:secret};
    const logged=await f.call('/owner/login',data,{Cookie:login.cookies[0].split(';')[0]});
    assert.equal(logged.status,303);assert.equal(logged.location,path);
    const old=logged.cookies[0].split(';')[0];
    const review=await f.call(path,undefined,{Cookie:old});
    assert.equal(review.status,200);assert.match(review.body,/Autorizar una transferencia PDF/);
    const oldDecision={reviewId:p.reviewId,csrf:csrf(review.body,'/owner/approve')};
    const fresh=await f.call(path+'&reauth=1',undefined,{Cookie:old});
    assert.equal(fresh.status,200);assert.match(fresh.body,/Acceder a la revisión/);
    const renewed=await f.call('/owner/login',{...data,csrf:csrf(fresh.body,'/owner/login')},{Cookie:fresh.cookies[0].split(';')[0]+'; '+old});
    assert.equal(renewed.status,303);const owner=renewed.cookies[0].split(';')[0];
    assert.notEqual(owner,old);
    assert.equal((await f.call('/owner/approve',oldDecision,{Cookie:old})).status,401);
    const current=await f.call(path,undefined,{Cookie:owner});assert.equal(current.status,200);
    const decision={reviewId:p.reviewId,csrf:csrf(current.body,'/owner/approve')};
    assert.equal((await f.call('/owner/approve?utm_source=chatgpt.com',decision,{Cookie:owner})).status,405);
    assert.equal(f.calls(),0);
    const approved=await f.call('/owner/approve',decision,{Cookie:owner});
    assert.equal(approved.status,200);assert.match(approved.body,/Integridad PDF verificada/);assert.match(approved.body,new RegExp(digest));
    assert.equal(f.calls(),1);
    assert.equal((await f.call('/owner/approve',decision,{Cookie:owner})).status,403);assert.equal(f.calls(),1);
  }finally{await f.close();}
});
