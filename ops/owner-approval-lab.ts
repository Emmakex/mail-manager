// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Lab-only CLI. All data synthetic; no production paths or SMTP imports.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,lstatSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {createOwnerApprovalClient} from '../src/owner-approval-client.ts';
import {publishRequestSchema} from '../src/owner-approval-publisher.ts';
import assert from 'node:assert/strict';
const [mode,dir,...extra]=process.argv.slice(2);
if(extra.length||!dir||!/^\/run\/mail-owner-approval-lab\.[A-Za-z0-9]+$/.test(dir))throw Error('Lab directory required');
const requestPath=join(dir,'request.json'),expectedPath=join(dir,'expected.json');
if(mode==='seed'){
  if(process.getuid?.()!==0||existsSync(requestPath))throw Error('Fresh root lab required');
  const box=new Outbox(join(dir,'ledger','outbox.sqlite')),db=new DatabaseSync(join(dir,'state','review.sqlite'));
  try{
    // A clean rollback journal fixture isolates root authorization mechanics.
    // The production WAL mount remains a separate live certification gate.
    box.db.exec('PRAGMA journal_mode=DELETE;');
    db.exec('PRAGMA journal_mode=DELETE;');
    const d=box.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Synthetic owner approval',body:'No transport. Synthetic fixture.',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    const plans=new OwnerReviewPlans(db,box.db),session='a'.repeat(64),p=plans.begin(d.id,session);
    const req={planId:p.planId,draftId:p.draftId,digest:p.digest};
    const decision=plans.decide({...req,decision:'approve'},session);
    if(decision.state!=='consumed')throw Error('Expected consumed decision');
    writeFileSync(requestPath,JSON.stringify(req),{flag:'wx',mode:0o644});
    writeFileSync(expectedPath,JSON.stringify(decision.manifest),{flag:'wx',mode:0o600});
  }finally{db.close();box.close();}
  console.log('LAB_SYNTHETIC_DECISION_READY');
}else if(mode==='allow'||mode==='deny'){
  const req=publishRequestSchema.parse(JSON.parse(readFileSync(requestPath,'utf8')));
  const client=createOwnerApprovalClient('/run/mail-owner-approval-lab.sock');
  if(mode==='allow'){
    const result=await client(req);
    assert.equal(result.id,req.draftId);assert.equal(result.digest,req.digest);assert.equal(result.approved,true);assert.equal(result.sent,false);
    console.log('LAB_EXACT_APPROVAL_RECEIPT_OK');
  }else{
    await assert.rejects(client(req),/not confirmed/);
    console.log('LAB_REQUEST_DENIED');
  }
}else if(mode==='verify'){
  if(process.getuid?.()!==0)throw Error('Root lab verification required');
  const req=publishRequestSchema.parse(JSON.parse(readFileSync(requestPath,'utf8'))),target=join(dir,'reviewed',req.draftId+'.json');
  const expected=readFileSync(expectedPath),actual=readFileSync(target),s=lstatSync(target),folder=lstatSync(join(dir,'reviewed'));
  assert.ok(s.isFile());assert.equal(s.uid,0);assert.equal(s.gid,folder.gid);assert.equal(s.mode&0o777,0o640);assert.equal(s.nlink,1);assert.deepEqual(actual,expected);
  const db=new DatabaseSync(join(dir,'ledger','outbox.sqlite'),{readOnly:true,allowExtension:false});
  try{const row=db.prepare('SELECT status,message_id FROM drafts WHERE id=?').get(req.draftId);assert.equal(row?.status,'prepared');assert.equal(row?.message_id,null);}finally{db.close();}
  console.log('LAB_ROOT_MANIFEST_AND_UNCHANGED_LEDGER_OK');
}else throw Error('Unknown lab operation');
