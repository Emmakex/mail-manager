// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {PdfReferenceIntakeLab} from '../src/pdf-reference-intake-lab.ts';
import {PdfOwnerReviewLab} from '../src/pdf-owner-review-lab.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
const now=1700000000000,digest='a'.repeat(64),ref={download_url:'https://fixture.example.test/a?sig=private-test',file_id:'private-id',mime_type:'application/pdf'};
const config={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://issuer.example.invalid/realms/mail',subject:'synthetic-owner',clientId:'mail-chatgpt-fixture'};
const valid={active:true,iss:config.issuer,sub:config.subject,client_id:config.clientId,aud:config.resource,exp:now/1000+60,scope:'mail:read'};
function setup(){
  let issued=0;
  const sessions=new OwnerSessions(async p=>p==='b'.repeat(64),()=>now);
  const owner=new PdfOwnerReviewLab(sessions,{issueSynthetic(){issued++;return 'c'.repeat(64);},consumeSynthetic(){throw Error('unexpected');}},()=>now);
  const intake=new PdfReferenceIntakeLab(owner,()=>now);
  return {owner,sessions,intake,issued:()=>issued,close(){intake.close();owner.close();}};
}
test('exact pre-armed reference produces review only, no owner decision or permit',async()=>{
  const f=setup();try{
    assert.throws(()=>f.intake.acceptSynthetic(ref));
    f.intake.armSynthetic(ref,digest,now+60000);
    assert.throws(()=>f.intake.armSynthetic(ref,digest,now+60000));
    const r=f.intake.acceptSynthetic(ref);assert.equal(r.approvalCreated,false);assert.equal(f.issued(),0);
    assert.doesNotMatch(JSON.stringify(r),/private-test|private-id/);
    assert.throws(()=>f.intake.acceptSynthetic(ref));
    assert.throws(()=>f.owner.review('oauth-token',r.reviewId));
    const t=await f.sessions.login('b'.repeat(64));assert.ok(t);
    const p=f.owner.review(t,r.reviewId);assert.equal(p.expectedSha256,digest);
    assert.equal(f.owner.decide(t,p.approve,r.reviewId,'approve').decision,'approve');assert.equal(f.issued(),1);
  }finally{f.close();}
});
test('mismatched or real destination burns armed synthetic attempt',()=>{
  const f=setup();try{
    for(const bad of [{...ref,file_id:'wrong'},{...ref,download_url:'https://example.com/a'},{...ref,file_name:'changed.pdf'}]){
      f.intake.armSynthetic(ref,digest,now+60000);
      assert.throws(()=>f.intake.acceptSynthetic(bad));assert.throws(()=>f.intake.acceptSynthetic(ref));
    }
    assert.throws(()=>f.intake.armSynthetic({...ref,download_url:'https://example.com/a'},digest,now+60000));
    assert.throws(()=>f.intake.armSynthetic(ref,digest,now));
    assert.equal(f.issued(),0);
  }finally{f.close();}
});
test('authenticated MCP intake is opt-in and does not accept digest or review flags',async()=>{
  const f=setup();let active=true;
  const policy=createResourcePolicy(config,async()=>({...valid,active}),()=>now);
  assert.throws(()=>makeStatusLab(policy,undefined,undefined,undefined,false,undefined,f.intake));
  const server=makeStatusLab(policy,undefined,undefined,undefined,true,undefined,f.intake).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const headers={authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'};
  const call=(method:string,params:unknown)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const invoke=(args:unknown)=>call('tools/call',{name:'mail_prepare_pdf_review_lab',arguments:args});
  try{
    const list=await (await call('tools/list',{})).text();assert.match(list,/mail_prepare_pdf_review_lab/);assert.doesNotMatch(list,/mail_check_pdf_bytes/);
    f.intake.armSynthetic(ref,digest,now+60000);
    const bad=await (await invoke({pdf:ref,expectedSha256:digest,reviewed:true})).text();assert.match(bad,/isError|error/i);
    active=false;assert.equal((await invoke({pdf:ref})).status,401);active=true;
    const good=await (await invoke({pdf:ref})).text();assert.match(good,/reviewPath/);assert.doesNotMatch(good,/private-test|private-id/);
    assert.equal(f.issued(),0);
    assert.match(await (await invoke({pdf:ref})).text(),/isError/);
  }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));f.close();}
});
