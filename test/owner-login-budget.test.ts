// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {persistentOwnerLoginBudget} from '../src/owner-login-budget.ts';
test('owner login budget persists across restarts and counts even malformed attempts',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-budget-')),path=join(dir,'review.sqlite');
  let db=new DatabaseSync(path),now=1000000,calls=0;
  try{
    const secret='a'.repeat(64),verify=async(p:string)=>{calls++;return p===secret;};
    let sessions=new OwnerSessions(verify,()=>now,persistentOwnerLoginBudget(db));
    for(let i=0;i<5;i++)assert.equal(await sessions.login('invalid'),null);
    db.close();db=new DatabaseSync(path);
    sessions=new OwnerSessions(verify,()=>now,persistentOwnerLoginBudget(db));
    assert.equal(await sessions.login(secret),null);assert.equal(calls,0);
    now+=300000;assert.ok(await sessions.login(secret));assert.equal(calls,1);
    // Successful verification does not erase the persistent rolling budget.
    for(let i=0;i<4;i++)assert.ok(await sessions.login(secret));
    assert.equal(await sessions.login(secret),null);assert.equal(calls,5);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('persistent budget fails closed on storage error',async()=>{
  const db=new DatabaseSync(':memory:');
  let calls=0;
  const s=new OwnerSessions(async()=>{calls++;return true;},Date.now,persistentOwnerLoginBudget(db));
  db.close();
  await assert.rejects(s.login('a'.repeat(64)));assert.equal(calls,0);
});
