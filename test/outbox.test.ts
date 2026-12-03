// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Outbox,draftSchema,checkApproval,executeApproved } from '../src/outbox.ts';
const input={brand:'kairoseth' as const,leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Internal synthetic fixture',body:'Test only.',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'};
const from='sender@example.invalid';
test('immutable draft deduplicates a lead and rejects changed message or recipient list',()=>{
  const box=new Outbox(':memory:');
  try{
    const d=box.prepare(input,from);
    assert.equal(box.prepare(input,from).id,d.id);
    assert.throws(()=>box.prepare({...input,body:'Changed'},from));
    assert.throws(()=>draftSchema.parse({...input,to:'a@example.invalid,b@example.invalid'}));
    assert.throws(()=>draftSchema.parse({...input,subject:'Test\r\nBcc: other'}));
  }finally{box.close();}
});
test('disabled and unapproved never invoke transport; exact approval claims once',async()=>{
  const box=new Outbox(':memory:');let sends=0;
  try{
    const d=box.prepare(input,from);
    const send=async()=>{sends++;return true;};
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:false,verify:()=>{},send}));
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{throw Error('No approval');},send}));
    assert.equal(sends,0);
    const result=await executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{},send});
    assert.equal(result.status,'accepted');
    assert.equal(result.deliveryConfirmed,false);
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{},send}));
    assert.equal(sends,1);
  }finally{box.close();}
});
test('transport uncertainty is terminal and does not retry',async()=>{
  const box=new Outbox(':memory:');
  try{
    const d=box.prepare(input,from);
    const opts={enabled:true,verify:()=>{},send:async()=>{throw Error('Synthetic timeout');}};
    assert.equal((await executeApproved(box,d.id,d.digest,opts)).status,'uncertain');
    await assert.rejects(executeApproved(box,d.id,d.digest,opts));
  }finally{box.close();}
});
test('approval binds exact ID, digest and expiration',()=>{
  const box=new Outbox(':memory:');
  try{
    const d=box.prepare(input,from);const now=1000;
    const a={id:d.id,digest:d.digest,expiresAt:now+1000};
    assert.doesNotThrow(()=>checkApproval(a,d.id,d.digest,now));
    assert.throws(()=>checkApproval(a,d.id,'0'.repeat(64),now));
    assert.throws(()=>checkApproval(a,d.id,d.digest,2000));
    assert.throws(()=>checkApproval({...a,expiresAt:now+86400001},d.id,d.digest,now));
  }finally{box.close();}
});

test('recipient and lead reservation survives restart and blocks cross-brand duplicates',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-manager-outbox-'));
  const path=join(dir,'outbox.sqlite');
  try{
    let first=new Outbox(path);
    let id:string,hash:string;
    try{
      const d=first.prepare(input,from);id=d.id;hash=d.digest;
      first.claim(id,hash);
    }finally{first.close();}
    const second=new Outbox(path);
    try{
      assert.equal(second.receipt(id!).status,'sending');
      assert.throws(()=>second.claim(id!,hash!));
      assert.throws(()=>second.prepare({...input,brand:'fliparas',leadId:'LEAD-9998',to:'RECIPIENT@example.invalid'},from));
      assert.throws(()=>second.prepare({...input,brand:'iaempleado',to:'different@example.invalid'},from));
      assert.equal(second.prepare({...input,brand:'iaempleado',leadId:'LEAD-9997',to:'different@example.invalid'},from).status,'prepared');
    }finally{second.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('suppression survives restart, blocks reservations across brands and is idempotent',()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-manager-suppression-'));
  const path=join(dir,'outbox.sqlite');
  try{
    const first=new Outbox(path);
    try{
      assert.deepEqual(first.suppress(input.to,'opt-out'),{blocked:true,created:true});
      assert.deepEqual(first.suppress(input.to.toUpperCase(),'owner-block'),{blocked:true,created:false});
      assert.throws(()=>first.suppress('other@example.invalid','unverified reason'));
      assert.equal(first.isSuppressed('other@example.invalid'),false);
    }finally{first.close();}
    const second=new Outbox(path);
    try{
      assert.equal(second.isSuppressed(input.to.toUpperCase()),true);
      assert.throws(()=>second.prepare(input,from));
      assert.throws(()=>second.prepare({...input,brand:'fliparas',leadId:'LEAD-9998'},from));
      assert.equal(second.prepare({...input,to:'other@example.invalid'},from).status,'prepared');
    }finally{second.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('a later suppression blocks an already prepared draft even with owner approval',async()=>{
  const box=new Outbox(':memory:');let sends=0;
  try{
    const d=box.prepare(input,from);
    box.suppress(input.to,'complaint');
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{},send:async()=>{sends++;return true;}}));
    assert.equal(sends,0);
    assert.equal(box.receipt(d.id).status,'prepared');
    assert.throws(()=>box.prepare(input,from));
  }finally{box.close();}
});
test('suppression is checked again after approval validation and before transport',async()=>{
  const box=new Outbox(':memory:');let sends=0;
  try{
    const d=box.prepare(input,from);
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{box.suppress(input.to,'opt-out');},send:async()=>{sends++;return true;}}));
    assert.equal(sends,0);
  }finally{box.close();}
});
