// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {PdfReferenceIntakeLab} from '../src/pdf-reference-intake-lab.ts';
import {PdfOwnerReviewLab} from '../src/pdf-owner-review-lab.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {makePdfIntakeSocketLab,createPdfIntakeSocketLab} from '../src/pdf-intake-socket-lab.ts';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import type {AddressInfo} from 'node:net';
const ref={download_url:'https://fixture.example.test/a?sig=private-test',file_id:'private-id',mime_type:'application/pdf'};
const digest='a'.repeat(64),password='b'.repeat(64);
async function setup(){
  const dir=mkdtempSync(join(tmpdir(),'pdf-intake-sock-')),path=join(dir,'intake.sock'),uid=process.getuid!();
  let issues=0;
  const sessions=new OwnerSessions(async p=>p===password);
  const owner=new PdfOwnerReviewLab(sessions,{issueSynthetic(){issues++;return 'c'.repeat(64);},consumeSynthetic(){throw Error('not used');}});
  const intake=new PdfReferenceIntakeLab(owner);
  const socket=makePdfIntakeSocketLab(intake);socket.server.listen(path);await once(socket.server,'listening');chmodSync(path,0o600);
  return {path,uid,sessions,owner,intake,client:createPdfIntakeSocketLab(path,uid),issues:()=>issues,
    arm:()=>intake.armSynthetic(ref,digest,Date.now()+60000),
    close:async()=>{const closed=once(socket.server,'close');socket.close();await closed;intake.close();owner.close();rmSync(dir,{recursive:true,force:true});}};
}
test('MCP gateway forwards exact synthetic reference through private socket, owner decision stays independent',async()=>{
  const f=await setup();
  const cfg={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://issuer.example.invalid/realms/mail',subject:'synthetic-owner',clientId:'fixture'};
  const policy=createResourcePolicy(cfg,async()=>({active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clientId,aud:cfg.resource,exp:Math.floor(Date.now()/1000)+60,scope:'mail:read'}));
  const gateway=makeStatusLab(policy,undefined,undefined,undefined,true,undefined,f.client).listen(0,'127.0.0.1');
  await once(gateway,'listening');
  try{
    f.arm();
    const response=await fetch('http://127.0.0.1:'+(gateway.address() as AddressInfo).port+'/mcp/mail-manager',{method:'POST',headers:{authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'mail_prepare_pdf_review_lab',arguments:{pdf:ref}}})});
    assert.equal(response.status,200);const body=await response.text();
    assert.doesNotMatch(body,/private-test|private-id/);
    const id=body.match(/\/owner\/pdf-review\?reviewId=([a-f0-9]{64})/)?.[1];assert.ok(id);
    assert.equal(f.issues(),0);assert.throws(()=>f.owner.review('oauth-token',id));
    const token=await f.sessions.login(password);assert.ok(token);
    const p=f.owner.review(token,id);assert.equal(p.expectedSha256,digest);
    assert.equal(f.owner.decide(token,p.approve,id,'approve').decision,'approve');assert.equal(f.issues(),1);
    await assert.rejects(f.client.acceptSynthetic(ref));
  }finally{gateway.closeAllConnections();await new Promise<void>(r=>gateway.close(()=>r()));await f.close();}
});
test('private intake channel rejects wrong socket metadata and burns mismatched reference',async()=>{
  const f=await setup();try{
    f.arm();chmodSync(f.path,0o666);await assert.rejects(f.client.acceptSynthetic(ref));
    chmodSync(f.path,0o600);await assert.rejects(createPdfIntakeSocketLab(f.path,f.uid+1).acceptSynthetic(ref));
    await assert.rejects(f.client.acceptSynthetic({...ref,file_id:'wrong'}));
    await assert.rejects(f.client.acceptSynthetic(ref));assert.equal(f.issues(),0);
  }finally{await f.close();}
});
test('private intake client rejects forged or oversized receipt without retry',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'pdf-intake-bad-')),path=join(dir,'intake.sock');let calls=0;
  const server=createServer({allowHalfOpen:true},s=>{s.on('error',()=>{});s.resume();s.on('end',()=>{calls++;s.end(Buffer.alloc(4101));});});
  server.listen(path);await once(server,'listening');chmodSync(path,0o600);
  try{await assert.rejects(createPdfIntakeSocketLab(path,process.getuid!()).acceptSynthetic(ref));assert.equal(calls,1);}
  finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
