// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sequenceRange,plainPart,checkUidValidity } from '../src/inbox.ts';
test('recent list bounded and empty inbox handled',()=>{
  assert.equal(sequenceRange(100,20),'81:100');
  assert.equal(sequenceRange(3,10),'1:3');
  assert.equal(sequenceRange(0,10),undefined);
  for(const n of [0,21,1.5,NaN])assert.throws(()=>sequenceRange(100,n));
});
test('only inline plain text selected; attachments and forwarded messages excluded',()=>{
  assert.equal(plainPart({type:'text/plain'}),'1');
  assert.equal(plainPart({type:'multipart/mixed',childNodes:[
    {type:'text/plain',part:'1',disposition:'attachment'},
    {type:'message/rfc822',part:'2',childNodes:[{type:'text/plain',part:'2.1'}]},
    {type:'multipart/alternative',part:'3',childNodes:[{type:'text/html',part:'3.1'},{type:'text/plain',part:'3.2'}]}
  ]}),'3.2');
  assert.equal(plainPart({type:'text/plain',part:'1',parameters:{name:'attached.txt'}}),undefined);
  assert.equal(plainPart({type:'text/html',part:'1'}),undefined);
  assert.equal(plainPart({type:'text/plain',part:'*'}),undefined);
});
test('UIDVALIDITY mismatch fails closed',()=>{
  assert.doesNotThrow(()=>checkUidValidity(123n,'123'));
  assert.throws(()=>checkUidValidity(124n,'123'));
});
