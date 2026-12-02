// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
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
