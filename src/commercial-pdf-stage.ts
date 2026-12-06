// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private commercial PDF staging primitive. NOT a download, browser authorization,
// approval publisher or SMTP tool. Production caller must independently verify a
// storage-specific owner decision and supply its exact immutable binding.
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync,writeFileSync,fsyncSync,linkSync,unlinkSync,readdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import * as z from 'zod/v4';
import {MAX_PDF,reviewedSchema,validatePdf} from './reviewed-send.ts';
import type {Draft} from './outbox.ts';

const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const COMMERCIAL_PDF_STAGE='/var/lib/mail-manager-pdf-attachments';
const MAX_HEADER=4096,MAX_RECORDS=32,MAX_TTL=3600000;
export const commercialPdfBindingSchema=z.strictObject({
  purpose:z.literal('commercial-pdf-storage-v1'),
  reviewId:hex,draftId:z.uuid(),draftDigest:hex,
  attachment:reviewedSchema.shape.attachment.unwrap(),
  expiresAt:z.number().int().positive()
});
export type CommercialPdfBinding=z.infer<typeof commercialPdfBindingSchema>;
const receiptSchema=z.strictObject({binding:commercialPdfBindingSchema,storedAt:z.number().int().nonnegative()});
const deny=()=>Error('Commercial PDF staging unavailable; reconcile before retry.');
function directory(dir:string,uid:number){
  const s=lstatSync(dir);
  if(!Number.isSafeInteger(uid)||uid<=0||!s.isDirectory()||s.uid!==uid||(s.mode&0o7777)!==0o700)throw deny();
}
function binding(raw:unknown,now:number){
  const b=commercialPdfBindingSchema.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||b.expiresAt<=now||b.expiresAt-now>MAX_TTL)throw deny();
  return b;
}
function target(dir:string,id:string){return join(dir,hex.parse(id)+'.stage');}
function syncDirectory(dir:string){const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}}
function exactRead(fd:number,buf:Buffer){
  let n=0;while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)throw deny();n+=count;}
}
function matchDraft(b:CommercialPdfBinding,draft:Pick<Draft,'id'|'digest'>){
  if(b.draftId!==draft.id||b.draftDigest!==draft.digest)throw deny();
}
// Called by a dedicated storage worker only after storage-specific approval.
// The binding is NOT proof of owner consent by itself. Diagnostic permits have
// a different strict schema and cannot be passed here.
export function stageCommercialPdf(dir:string,uid:number,authorizedBinding:unknown,bytes:Buffer,now=Date.now()){
  directory(dir,uid);
  if(process.getuid?.()!==uid||!Buffer.isBuffer(bytes))throw deny();
  const b=binding(authorizedBinding,now);
  validatePdf(bytes,b.attachment);
  if(readdirSync(dir).length>=MAX_RECORDS)throw deny();
  const record=receiptSchema.parse({binding:b,storedAt:now});
  const header=Buffer.from(JSON.stringify(record),'utf8');
  if(header.length>MAX_HEADER)throw deny();
  const prefix=Buffer.alloc(4);prefix.writeUInt32BE(header.length);
  const temp=join(dir,'.'+randomBytes(32).toString('hex')+'.tmp'),path=target(dir,b.reviewId);
  let fd:number|undefined,created=false;
  try{
    fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);created=true;
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&0o777)!==0o600)throw deny();
    writeFileSync(fd,prefix);writeFileSync(fd,header);writeFileSync(fd,bytes);fsyncSync(fd);
    closeSync(fd);fd=undefined;
    // One atomic object: metadata and bytes cannot be published independently.
    // No overwrite, even if a duplicate request supplies identical bytes.
    linkSync(temp,path);
    unlinkSync(temp);created=false;
    syncDirectory(dir);
    return {reviewId:b.reviewId,draftId:b.draftId,draftDigest:b.draftDigest,attachment:b.attachment,expiresAt:b.expiresAt,attachmentStored:true as const,approvalCreated:false as const,sent:false as const};
  }finally{if(fd!==undefined)closeSync(fd);if(created)unlinkSync(temp);}
}
// Root approval boundary can read a stage only against the independently
// reviewed binding AND freshly revalidated prepared draft. No manifest writes.
// Caller must wipe returned bytes after use.
export function readStagedCommercialPdf(dir:string,uid:number,reviewedBinding:unknown,draft:Pick<Draft,'id'|'digest'>,now=Date.now()){
  directory(dir,uid);
  if(process.getuid?.()!==0&&process.getuid?.()!==uid)throw deny();
  const b=binding(reviewedBinding,now);matchDraft(b,draft);
  const fd=openSync(target(dir,b.reviewId),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let bytes:Buffer|undefined,success=false;
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&0o777)!==0o600||s.size<10||s.size>MAX_PDF+MAX_HEADER+4)throw deny();
    const prefix=Buffer.alloc(4);exactRead(fd,prefix);
    const length=prefix.readUInt32BE(0);
    if(length<1||length>MAX_HEADER||s.size!==4+length+b.attachment.size)throw deny();
    const header=Buffer.alloc(length);exactRead(fd,header);
    const r=receiptSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(header)));
    if(JSON.stringify(r)!==header.toString('utf8')||JSON.stringify(r.binding)!==JSON.stringify(b)||r.storedAt>now||r.storedAt>=b.expiresAt||b.expiresAt-r.storedAt>MAX_TTL)throw deny();
    bytes=Buffer.alloc(b.attachment.size);exactRead(fd,bytes);
    if(readSync(fd,Buffer.alloc(1),0,1,null)!==0)throw deny();
    const end=fstatSync(fd);
    if(end.size!==s.size||end.mtimeMs!==s.mtimeMs||end.ctimeMs!==s.ctimeMs)throw deny();
    validatePdf(bytes,b.attachment);
    success=true;return {attachment:b.attachment,bytes};
  }finally{closeSync(fd);if(!success)bytes?.fill(0);}
}

// Bounded expiry cleanup, run under the dedicated storage UID with the storage
// worker quiesced (operator/runtime must enforce mutual exclusion). Never follow
// symlinks, never traverse nested directories, never touch unrelated names.
// Old malformed files and abandoned temporary packages can only be removed
// after the maximum possible retention window measured from their modification.
// This unlinks data; it is not a claim of forensic erasure on SSD/backups.
export function cleanupCommercialPdfStage(dir:string,uid:number,now=Date.now()){
  directory(dir,uid);
  if(process.getuid?.()!==uid||!Number.isSafeInteger(now)||now<0)throw deny();
  const names=readdirSync(dir);
  if(names.length>MAX_RECORDS*2)throw deny();
  let removed=0,retained=0,requiresReview=0;
  for(const name of names){
    const isStage=/^[a-f0-9]{64}\.stage$/.test(name),isTemp=/^\.[a-f0-9]{64}\.tmp$/.test(name);
    if(!isStage&&!isTemp){requiresReview++;continue;}
    const path=join(dir,name);
    const entry=lstatSync(path);
    if(!entry.isFile()||entry.uid!==uid||(entry.mode&0o777)!==0o600||entry.nlink!==1){requiresReview++;continue;}
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const s=fstatSync(fd);
      if(!s.isFile()||s.uid!==uid||(s.mode&0o777)!==0o600||s.nlink!==1||s.mtimeMs>now){requiresReview++;continue;}
      let expired=now-s.mtimeMs>=MAX_TTL;
      if(isStage&&!expired&&s.size>=10&&s.size<=MAX_PDF+MAX_HEADER+4){
        try{
          const prefix=Buffer.alloc(4);exactRead(fd,prefix);
          const length=prefix.readUInt32BE(0);
          if(length<1||length>MAX_HEADER)throw deny();
          const header=Buffer.alloc(length);exactRead(fd,header);
          const r=receiptSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(header)));
          if(JSON.stringify(r)!==header.toString('utf8')||r.binding.reviewId+'.stage'!==name||
             s.size!==4+length+r.binding.attachment.size||r.storedAt>now||
             r.binding.expiresAt<=r.storedAt||r.binding.expiresAt-r.storedAt>MAX_TTL)throw deny();
          expired=r.binding.expiresAt<=now;
        }catch{requiresReview++;continue;}
      }
      if(!expired){retained++;continue;}
      const current=lstatSync(path);
      if(current.dev!==s.dev||current.ino!==s.ino||current.nlink!==1||current.size!==s.size||current.mtimeMs!==s.mtimeMs||current.ctimeMs!==s.ctimeMs)throw deny();
      unlinkSync(path);removed++;
    }finally{closeSync(fd);}
  }
  if(removed)syncDirectory(dir);
  return {removed,retained,requiresReview};
}
