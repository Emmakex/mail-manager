// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {RemoteOwnerReviewPlans} from '../src/owner-review-plans.ts';
import {createOwnerDraftClient,makeOwnerDraftServer,localOwnerDraftReader,parseOwnerDraft} from '../src/owner-draft-reader.ts';
test('real owner-only Unix draft reader supports review without direct ledger access; revalidates suppression and session',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-reader-')),path=join(dir,'outbox.sqlite'),sock=join(dir,'read.sock');
  const box=new Outbox(path),db=new DatabaseSync(':memory:');
  for(const suffix of ['','-wal','-shm'])chmodSync(path+suffix,0o600);
  const input={brand:'kairoseth' as const,leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Fixture',body:'Exact message',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'};
  const d=box.prepare(input,'sender@example.invalid'),session='a'.repeat(64);
  const server=makeOwnerDraftServer(localOwnerDraftReader(path)).listen(sock);await once(server,'listening');
  let active=true;
  const client=createOwnerDraftClient(sock),plans=new RemoteOwnerReviewPlans(db,client,s=>s===session&&active);
  try{
    assert.equal((await client(d.id)).digest,d.digest);
    assert.throws(()=>parseOwnerDraft({...box.draft(d.id),body:'changed'},d.id));
    const p=await plans.begin(d.id,session);
    assert.equal((await plans.preview(p.planId,session)).body,input.body);
    active=false;await assert.rejects(plans.preview(p.planId,session));active=true;
    box.suppress(input.to,'owner-block');
    await assert.rejects(plans.decide({planId:p.planId,draftId:d.id,digest:d.digest,decision:'approve'},session));
    assert.equal(box.receipt(d.id).status,'prepared');
    assert.equal(db.prepare('SELECT count(*) AS n FROM owner_review_approvals').get()?.n,0);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();box.close();rmSync(dir,{recursive:true,force:true});}
});
test('remote plan refuses a session that expires during asynchronous read',async()=>{
  const box=new Outbox(':memory:'),db=new DatabaseSync(':memory:');
  try{
    const d=box.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Fixture',body:'Exact message',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    let active=true;
    const plans=new RemoteOwnerReviewPlans(db,async id=>{active=false;return box.draft(id);},()=>active);
    await assert.rejects(plans.begin(d.id,'a'.repeat(64)));
    assert.equal(db.prepare('SELECT count(*) AS n FROM owner_review_plans').get()?.n,0);
  }finally{db.close();box.close();}
});
