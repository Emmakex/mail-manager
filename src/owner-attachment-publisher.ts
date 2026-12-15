// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private publication primitive; no transport, public route or caller paths.
// Trusted adapter must hold the shared publication exclusion and use the fixed
// stage and review directories. A partial write is uncertain, never retried.
import type {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,fchmodSync,fchownSync,writeFileSync,fsyncSync,linkSync,unlinkSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readAttachmentApproval} from './owner-attachment-approval.ts';
import {readReviewableDraft} from './owner-review-plans.ts';
import {readStagedCommercialPdf,COMMERCIAL_PDF_STAGE} from './commercial-pdf-stage.ts';
import {reviewedSchema,validatePdf,checkReviewDirectory,REVIEW_DIR} from './reviewed-send.ts';
const deny=()=>Error('Attachment approval publication unavailable; reconcile before retry.');
function absent(p:string){try{lstatSync(p);throw deny();}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
function exclusiveFile(dir:string,target:string,bytes:Buffer,uid:number,gid:number){
  const temp=join(dir,'.approval-'+randomBytes(32).toString('hex'));
  const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{
    try{
      const s=fstatSync(fd);if(!s.isFile()||s.uid!==uid||s.nlink!==1)throw deny();
      if(s.gid!==gid)fchownSync(fd,uid,gid);
      fchmodSync(fd,0o640);writeFileSync(fd,bytes);fsyncSync(fd);
    }finally{closeSync(fd);}
    linkSync(temp,target);
    const d=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{fsyncSync(d);}finally{closeSync(d);}
  }finally{unlinkSync(temp);}
}
export function writeExclusiveAttachmentManifest(dir:string,uid:number,gid:number,raw:unknown,bytes:Buffer){
  const m=reviewedSchema.parse(raw);
  if(!m.attachment||process.getuid?.()!==uid)throw deny();
  const d=lstatSync(dir);
  if(!d.isDirectory()||d.uid!==uid||d.gid!==gid||(d.mode&0o022)!==0)throw deny();
  validatePdf(bytes,m.attachment);
  const target=join(dir,m.id+'.json'),pdf=join(dir,m.id+'.pdf');
  absent(target);absent(pdf);
  // Publish bytes first, manifest last. Never remove an already-linked
  // object after an ambiguous failure, and never replace an existing pair.
  exclusiveFile(dir,pdf,bytes,uid,gid);
  exclusiveFile(dir,target,Buffer.from(JSON.stringify(m)),uid,gid);
  return {id:m.id,digest:m.digest,expiresAt:m.expiresAt,approved:true as const,sent:false as const};
}
export function publishRootAttachmentApproval(plans:DatabaseSync,ledger:DatabaseSync,raw:unknown,storageUid:number){
  if(process.getuid?.()!==0||plans===ledger)throw deny();
  const dir=checkReviewDirectory(),{request,binding,expiresAt}=readAttachmentApproval(plans,raw);
  const draft=readReviewableDraft(ledger,request.draftId);
  if(draft.thread)throw deny();
  if(draft.digest!==request.digest)throw deny();
  const staged=readStagedCommercialPdf(COMMERCIAL_PDF_STAGE,storageUid,binding,draft);
  try{
    const current=readAttachmentApproval(plans,raw);
    if(JSON.stringify(current.binding)!==JSON.stringify(binding)||current.expiresAt!==expiresAt||
      readReviewableDraft(ledger,request.draftId).digest!==request.digest)throw deny();
    return writeExclusiveAttachmentManifest(REVIEW_DIR,0,dir.gid,{id:draft.id,digest:draft.digest,expiresAt,format:'html-v1',attachment:binding.attachment},staged.bytes);
  }finally{staged.bytes.fill(0);}
}
