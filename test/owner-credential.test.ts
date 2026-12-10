// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {exactOwnerReadAcl,readSystemdOwnerVerifier,readSystemdDispatchKey} from '../src/owner-credential.ts';
import {mkdtempSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
function acl(uid:number){
  const b=Buffer.alloc(44);b.writeUInt32LE(2);
  [[1,4,0xffffffff],[2,4,uid],[4,0,0xffffffff],[16,4,0xffffffff],[32,0,0xffffffff]].forEach(([tag,perm,id],i)=>{const off=4+i*8;b.writeUInt16LE(tag,off);b.writeUInt16LE(perm,off+2);b.writeUInt32LE(id,off+4);});
  return b;
}
test('exact systemd credential ACL admits only the dedicated reader',()=>{
  const uid=988,b=acl(uid);
  assert.equal(exactOwnerReadAcl(b,uid),true);
  assert.equal(exactOwnerReadAcl(b,uid+1),false);
  for(const off of [6,14,22,30,38]){
    const altered=Buffer.from(b);altered.writeUInt16LE(7,off);
    assert.equal(exactOwnerReadAcl(altered,uid),false);
  }
  assert.equal(exactOwnerReadAcl(Buffer.concat([b,Buffer.alloc(8)]),uid),false);
  assert.equal(exactOwnerReadAcl(b.subarray(0,40),uid),false);
  assert.equal(exactOwnerReadAcl(b,0),false);
});
test('private credential owner mode works; ordinary group/world-readable files denied',()=>{
  const dir=mkdtempSync(join(tmpdir(),'owner-credential-')),p=join(dir,'verifier.json');
  try{
    const verifier={salt:'a'.repeat(64),digest:'b'.repeat(128)},uid=process.getuid!();
    writeFileSync(p,JSON.stringify(verifier),{mode:0o400});
    assert.deepEqual(readSystemdOwnerVerifier(p,uid),verifier);
    for(const mode of [0o600,0o644,0o440,0o444]){
      chmodSync(p,mode);
      assert.throws(()=>readSystemdOwnerVerifier(p,uid));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('dispatch key shares exact private systemd credential policy and requires 32 bytes',()=>{
  const dir=mkdtempSync(join(tmpdir(),'dispatch-credential-')),p=join(dir,'dispatch.key'),uid=process.getuid!();
  try{
    const key=Buffer.alloc(32,7);
    writeFileSync(p,key,{mode:0o400});
    const result=readSystemdDispatchKey(p,uid);
    try{assert.deepEqual(result,key);}finally{result.fill(0);}
    for(const mode of [0o600,0o440,0o444,0o644,0o4000|0o400]){
      chmodSync(p,mode);assert.throws(()=>readSystemdDispatchKey(p,uid));
    }
    chmodSync(p,0o600);writeFileSync(p,Buffer.alloc(31));chmodSync(p,0o400);
    assert.throws(()=>readSystemdDispatchKey(p,uid));
    chmodSync(p,0o600);writeFileSync(p,Buffer.alloc(33));chmodSync(p,0o400);
    assert.throws(()=>readSystemdDispatchKey(p,uid));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
