// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private destination handoff candidate. Never expose a permit writer through
// MCP/HTTP. Only the trusted root provisioner may publish readiness after
// independent destination review and effective OS isolation verification.
import * as z from 'zod/v4';
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync} from 'node:fs';
import {commercialPdfCaptureReceipt,parseCommercialPdfCapturePolicy,type CommercialPdfCapturedFlow} from './commercial-pdf-captured-flow.ts';
import {issueReviewedCommercialPermit} from './commercial-pdf-destination-review.ts';
import {parseCommercialStoragePermit,type CommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import {renderCommercialPdfWorkerJob} from './commercial-pdf-worker-job.ts';
const deny=()=>Error('Commercial PDF private handoff unavailable.');
const uid=z.number().int().positive().max(4294967294);
const readySchema=z.strictObject({purpose:z.literal('commercial-pdf-worker-ready-v1'),permit:z.unknown(),ownerUid:uid,storageUid:uid});
const ROOT='/run/mail-pdf-storage';
const MAX=4096;
// Build a candidate, not an assertion that the OS job has been installed.
// The ready payload may only be published after the trusted provisioner
// has checked the actual worker identity, key, credential, cgroup and socket.
export function planCommercialPdfPrivateHandoff(policy:unknown,capture:unknown,hosts:unknown,snapshot:unknown,selection:unknown,ownerUid:number,storageUid:number,now=Date.now()){
  const permit=issueReviewedCommercialPermit(policy,capture,hosts,snapshot,selection,now);
  const job=renderCommercialPdfWorkerJob(permit,ownerUid,storageUid,now);
  return {job,readyPath:job.directory+'/ready.json',
    candidateReadyJson:JSON.stringify({purpose:'commercial-pdf-worker-ready-v1',permit,ownerUid,storageUid})+'\n'};
}
export function validateCommercialPdfReady(raw:unknown,policy:unknown,capture:unknown,ownerUid:number,storageUid:number,now=Date.now()){
  const r=readySchema.parse(raw),p=parseCommercialPdfCapturePolicy(policy,now),c=commercialPdfCaptureReceipt.parse(capture);
  const permit=parseCommercialStoragePermit(r.permit,now);
  if(r.ownerUid!==ownerUid||r.storageUid!==storageUid||r.ownerUid===r.storageUid||
     c.reviewId!==p.binding.reviewId||c.expiresAt!==p.expiresAt||
     JSON.stringify(permit.binding)!==JSON.stringify(p.binding)||
     permit.referenceCommitment!==c.referenceCommitment||permit.host!==c.referenceHost||
     permit.expiresAt>p.expiresAt)throw deny();
  return permit;
}
function dir(path:string,mode:number,gid=0){
  const s=lstatSync(path);
  if(!s.isDirectory()||s.uid!==0||s.gid!==gid||(s.mode&0o7777)!==mode)throw deny();
}
// Root creates jobs/ 0755, exact review directory root:owner-group 0750,
// and atomically publishes ready.json root:owner-group 0640, nlink=1.
// The worker key/permit credentials remain separate root-only files.
// The owner process cannot replace any ancestor or publish its own readiness.
export function readCommercialPdfReady(policy:unknown,capture:unknown,ownerUid:number,ownerGid:number,storageUid:number,now=Date.now()){
  if(process.getuid?.()!==ownerUid||process.getgid?.()!==ownerGid||!uid.safeParse(ownerGid).success)throw deny();
  const p=parseCommercialPdfCapturePolicy(policy,now);
  const path=ROOT+'/jobs/'+p.binding.reviewId;
  dir(ROOT,0o755);dir(ROOT+'/jobs',0o755);dir(path,0o750,ownerGid);
  const fd=openSync(path+'/ready.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const bytes=Buffer.alloc(MAX+1);
  try{
    const before=fstatSync(fd);
    if(!before.isFile()||before.uid!==0||before.gid!==ownerGid||before.nlink!==1||
       (before.mode&0o7777)!==0o640||before.size<1||before.size>MAX)throw deny();
    let n=0;
    while(n<=MAX){const k=readSync(fd,bytes,n,MAX+1-n,null);if(!k)break;n+=k;if(n>MAX)throw deny();}
    const after=fstatSync(fd);
    if(n!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1)throw deny();
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n)));
    const permit=validateCommercialPdfReady(raw,p,capture,ownerUid,storageUid,now);
    const socket=lstatSync(ROOT+'/worker.sock');
    if(!socket.isSocket()||socket.uid!==0||socket.gid!==ownerGid||(socket.mode&0o7777)!==0o660)throw deny();
    return permit;
  }finally{bytes.fill(0);closeSync(fd);}
}
// The actual captured flow independently verifies the signed reference's
// commitment when binding. This is not consent to store or send. A future
// runtime must call only after provisioning, and close/revoke on failure.
export function bindCommercialPdfReady(flow:CommercialPdfCapturedFlow,policy:unknown,capture:unknown,ownerUid:number,ownerGid:number,storageUid:number,now=Date.now()){
  return flow.bindReviewedPermit(readCommercialPdfReady(policy,capture,ownerUid,ownerGid,storageUid,now));
}

// In-memory readiness lease: only the authenticated owner preview may bind
// the exact captured reference. Re-check the root-published permit before
// every later browser action and during dispatch. A revoked or changed
// readiness after binding is terminal, even if a matching file reappears.
// The read callback is private runtime configuration, never a request field.
export class CommercialPdfReadyLease{
  readonly #read:()=>CommercialStoragePermit;
  readonly #flow:Pick<CommercialPdfCapturedFlow,'bindReviewedPermit'|'close'>;
  #permit?:CommercialStoragePermit;
  #closed=false;
  constructor(flow:Pick<CommercialPdfCapturedFlow,'bindReviewedPermit'|'close'>,read:()=>CommercialStoragePermit){
    this.#flow=flow;this.#read=read;
  }
  bind(){
    if(this.#closed)throw deny();
    if(this.#permit){this.assertReady();return;}
    // An absent or invalid pre-binding permit has no authorization effect.
    // Once the exact binding attempt begins, failure is terminal.
    const permit=this.#read();
    try{this.#flow.bindReviewedPermit(permit);this.#permit=structuredClone(permit);}
    catch{this.close();throw deny();}
  }
  assertReady(){
    if(this.#closed||!this.#permit)throw deny();
    try{
      if(JSON.stringify(this.#read())!==JSON.stringify(this.#permit))throw deny();
    }catch{this.close();throw deny();}
  }
  active(){
    try{this.assertReady();return true;}catch{return false;}
  }
  close(){if(this.#closed)return;this.#closed=true;this.#permit=undefined;this.#flow.close();}
}
