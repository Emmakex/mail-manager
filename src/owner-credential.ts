// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// systemd LoadCredential may use an ACL instead of changing file ownership.
// Read only the fixed credential; never log its bytes, verifier, or raw errors.
import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {parseOwnerVerifier} from './owner-review-session.ts';
const UNDEFINED_ID=0xffffffff;
export function exactOwnerReadAcl(data:Buffer,uid:number):boolean{
  // Linux system.posix_acl_access v2: header + 5 little-endian entries.
  if(!Number.isInteger(uid)||uid<=0||uid>=UNDEFINED_ID||data.length!==44||data.readUInt32LE(0)!==2)return false;
  const expected=[[1,4,UNDEFINED_ID],[2,4,uid],[4,0,UNDEFINED_ID],[16,4,UNDEFINED_ID],[32,0,UNDEFINED_ID]];
  return expected.every(([tag,perm,id],i)=>{
    const offset=4+i*8;
    return data.readUInt16LE(offset)===tag&&data.readUInt16LE(offset+2)===perm&&data.readUInt32LE(offset+4)===id;
  });
}
function readSystemdPrivateCredential(path:string,uid:number,max:number){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd),mode=s.mode&0o7777;
    if(!s.isFile()||s.nlink!==1||s.size<1||s.size>max)throw Error('Unsafe owner verifier');
    if(mode===0o400&&s.uid===uid){
      // systemd fallback: private owner-readable file in its credential mount.
    }else if(mode===0o440&&s.uid===0&&s.gid===0){
      // ACL mask appears as group-read in stat. Require the precise ACL on
      // the already-open descriptor (not a path susceptible to substitution).
      const probe=spawnSync('/usr/bin/python3',['-I','-B','-c','import os,sys;sys.stdout.buffer.write(os.getxattr(3,"system.posix_acl_access"))'],{
        stdio:['ignore','pipe','ignore',fd],timeout:2000,maxBuffer:256,env:{PATH:'/usr/bin:/bin',LANG:'C'}
      });
      if(probe.status!==0||!Buffer.isBuffer(probe.stdout)||!exactOwnerReadAcl(probe.stdout,uid))throw Error('Unsafe owner credential ACL');
    }else throw Error('Unsafe owner verifier mode');
    const data=readFileSync(fd);
    if(data.length!==s.size)throw Error('Credential changed');
    return data;
  }finally{closeSync(fd);}
}

export function readSystemdOwnerVerifier(path:string,uid:number){
  const data=readSystemdPrivateCredential(path,uid,4096);
  try{return parseOwnerVerifier(JSON.parse(data.toString('utf8')));}finally{data.fill(0);}
}
// Same descriptor-bound, exact ACL policy as the existing owner verifier.
// A 0440 stat mode alone is never permission to read a shared group key.
export function readSystemdDispatchKey(path:string,uid:number){
  const data=readSystemdPrivateCredential(path,uid,32);
  if(data.length!==32){data.fill(0);throw Error('Unsafe dispatch credential size');}
  return data;
}
