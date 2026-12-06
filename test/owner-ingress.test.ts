// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {OwnerIngress,ownerSource} from '../src/owner-ingress.ts';
test('exact source parsing and canonical IPv6 subnet quota',()=>{
  assert.equal(ownerSource('192.0.2.1'),'192.0.2.1');
  assert.equal(ownerSource('::ffff:192.0.2.1'),'192.0.2.1');
  assert.equal(ownerSource('::ffff:c000:201'),'192.0.2.1');
  assert.equal(ownerSource('2001:db8:1:2::1'),ownerSource('2001:0db8:0001:0002::abcd'));
  assert.notEqual(ownerSource('2001:db8:1:2::1'),ownerSource('2001:db8:1:3::1'));
  for(const x of [undefined,'','192.0.2.1, 198.51.100.1','fe80::1%eth0','127.0.0.1:12','example.invalid'])assert.equal(ownerSource(x),undefined);
});
test('bounded source and global admission; source isolation and expiry',()=>{
  const g=new OwnerIngress(),a=g.key('192.0.2.1')!,b=g.key('192.0.2.2')!,now=100000;
  for(let i=0;i<12;i++)assert.equal(g.admit(a,now),true);
  assert.equal(g.admit(a,now),false);
  assert.equal(g.admit(b,now),true);
  for(let i=0;i<83;i++)assert.equal(g.admit(g.key('198.51.100.'+(i+1))!,now),true);
  assert.equal(g.admit(g.key('203.0.113.1')!,now),false);
  assert.equal(g.admit(a,now+60000),true);
  assert.notEqual(a,new OwnerIngress().key('192.0.2.1'));
});
