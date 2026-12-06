// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {OwnerSessions,makeOwnerVerifier,verifyOwnerPassword,parseOwnerVerifier,ownerPostAllowed,ownerCookie,clearOwnerCookie,readOwnerCookie,OWNER_ORIGIN,OWNER_COOKIE,type OwnerAction} from '../src/owner-review-session.ts';
const secret='a'.repeat(64),wrong='b'.repeat(64),draftId='12345678-1234-4234-8234-123456789abc';
const action={purpose:'decide',decision:'approve',draftId,planId:'c'.repeat(64),digest:'d'.repeat(64)} as const;
function fixture(){
  let now=1000000,calls=0;
  const sessions=new OwnerSessions(async p=>{calls++;return p===secret;},()=>now);
  return {sessions,advance:(ms:number)=>{now+=ms;},calls:()=>calls,now:()=>now};
}
test('real scrypt verifier, fresh salt and exact independent password',async()=>{
  const a=await makeOwnerVerifier(secret),b=await makeOwnerVerifier(secret);
  assert.notEqual(a.salt,b.salt);
  assert.equal(await verifyOwnerPassword(a,secret),true);
  assert.equal(await verifyOwnerPassword(a,wrong),false);
  assert.equal(await verifyOwnerPassword(a,'oauth-token'),false);
  assert.throws(()=>parseOwnerVerifier({...a,password:secret}));
  await assert.rejects(makeOwnerVerifier('short'));
});
test('successful login rotates session; strict absolute expiration',async()=>{
  const f=fixture(),s=f.sessions;
  assert.equal(s.authenticated(secret),false);
  const a=await s.login(secret);assert.ok(a);
  const b=await s.login(secret);assert.ok(b);
  assert.notEqual(a,b);assert.equal(s.authenticated(a),false);
  assert.equal(s.authenticated(b),true);
  f.advance(600000);assert.equal(s.authenticated(b),false);
  assert.throws(()=>s.issue(b,action));
});
test('five failed attempts block further work, then expire',async()=>{
  const f=fixture();
  for(let i=0;i<5;i++)assert.equal(await f.sessions.login(wrong),null);
  assert.equal(await f.sessions.login(secret),null);
  assert.equal(f.calls(),5);
  f.advance(300000);assert.ok(await f.sessions.login(secret));assert.equal(f.calls(),6);
});
test('malformed attempts also consume budget without running scrypt',async()=>{
  const f=fixture();
  for(let i=0;i<5;i++)assert.equal(await f.sessions.login('bad'),null);
  assert.equal(await f.sessions.login(secret),null);assert.equal(f.calls(),0);
});
test('parallel login never launches overlapping expensive verification',async()=>{
  let finish:(v:boolean)=>void=()=>{};
  const s=new OwnerSessions(()=>new Promise<boolean>(resolve=>{finish=resolve;}));
  const pending=s.login(secret);assert.equal(await s.login(secret),null);
  finish(true);assert.ok(await pending);
});
test('CSRF exact draft, plan, digest and purpose; single consumption',async()=>{
  const s=fixture().sessions,t=await s.login(secret);assert.ok(t);
  const c=s.issue(t,action);
  assert.equal(s.consume(wrong,c,action),false);
  assert.equal(s.consume(t,c,{...action,digest:wrong}),false);
  assert.equal(s.consume(t,c,{...action,planId:wrong}),false);
  assert.equal(s.consume(t,c,{purpose:'begin',draftId}),false);
  assert.equal(s.consume(t,c,{...action,extra:'bad'} as OwnerAction),false);
  assert.equal(s.consume(t,c,action),true);
  assert.equal(s.consume(t,c,action),false);
});
test('CSRF expires at plan deadline and newly issued challenge invalidates old one',async()=>{
  const f=fixture(),s=f.sessions,t=await s.login(secret);assert.ok(t);
  const c=s.issue(t,action),d=s.issue(t,action,f.now()+1000);
  assert.equal(s.consume(t,c,action),false);
  f.advance(1000);assert.equal(s.consume(t,d,action),false);
  assert.throws(()=>s.issue(t,action,f.now()));
});
test('logout is CSRF-protected; no replay',async()=>{
  const s=fixture().sessions,t=await s.login(secret);assert.ok(t);
  const review=s.issue(t,action);
  assert.equal(s.logout(t,review),false);
  const logout=s.issue(t,{purpose:'logout'});
  assert.equal(s.logout(t,logout),true);
  assert.equal(s.authenticated(t),false);assert.equal(s.logout(t,logout),false);
});
test('strict origin and content-type; hardened host-only cookies',()=>{
  assert.equal(ownerPostAllowed(OWNER_ORIGIN,'application/x-www-form-urlencoded'),true);
  for(const origin of [undefined,'null','https://foreign.invalid',OWNER_ORIGIN+'/'])assert.equal(ownerPostAllowed(origin,'application/x-www-form-urlencoded'),false);
  assert.equal(ownerPostAllowed(OWNER_ORIGIN,'application/json'),false);
  assert.equal(readOwnerCookie('other=ok; '+OWNER_COOKIE+'='+secret),secret);
  assert.equal(readOwnerCookie(OWNER_COOKIE+'='+secret+'; '+OWNER_COOKIE+'='+wrong),undefined);
  assert.equal(readOwnerCookie(OWNER_COOKIE+'=%61'),undefined);
  assert.match(ownerCookie(secret),/Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=600$/);
  assert.doesNotMatch(ownerCookie(secret),/Domain=/i);
  assert.match(clearOwnerCookie(),/Max-Age=0$/);
});

test('review decision tokens are distinct, action-bound, and mutually invalidating',async()=>{
  const f=fixture(),s=f.sessions,t=await s.login(secret);assert.ok(t);
  const ref={planId:action.planId,draftId,digest:action.digest};
  const approve={...ref,purpose:'decide',decision:'approve'} as const,reject={...ref,purpose:'decide',decision:'reject'} as const;
  const pair=s.issueReview(t,ref,f.now()+1000,true);
  assert.ok(pair.approve);assert.notEqual(pair.approve,pair.reject);
  assert.equal(s.consume(t,pair.reject,approve),false);
  assert.equal(s.consume(t,pair.approve,reject),false);
  assert.equal(s.consume(t,pair.approve,approve),true);
  assert.equal(s.consume(t,pair.reject,reject),false);
  const readOnly=s.issueReview(t,ref,f.now()+1000,false);
  assert.equal(readOnly.approve,undefined);
  assert.equal(s.consume(t,readOnly.reject,reject),true);
});
