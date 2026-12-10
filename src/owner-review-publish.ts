// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Root-only, fixed directory publication. No network, command execution or sending.
import {constants,openSync,closeSync,writeFileSync,fchmodSync,fchownSync,fsyncSync,linkSync,unlinkSync,lstatSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {REVIEW_DIR,checkReviewDirectory,reviewedSchema,validatePdf,readRootFile,MAX_PDF} from './reviewed-send.ts';

function syncDirectory(dir:string){
  const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{fsyncSync(fd);}finally{closeSync(fd);}
}

// Exclusive final publication; a crash can leave an orphan temp/PDF but cannot
// silently replace an existing authorization. Keep such failures for reconciliation.
function publishOne(dir:string,name:string,bytes:Buffer,gid:number){
  const temp=dir+'/.owner-stage-'+randomUUID();
  const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{
    writeFileSync(fd,bytes);
    fchownSync(fd,0,gid);
    fchmodSync(fd,0o640);
    fsyncSync(fd);
  }finally{closeSync(fd);}
  try{
    linkSync(temp,dir+'/'+name);
    syncDirectory(dir);
  }finally{unlinkSync(temp);}
  syncDirectory(dir);
}
export function publishOwnerReview(raw:unknown,pdf:Buffer){
  if(process.getuid?.()!==0)throw Error('Root broker required');
  const a=reviewedSchema.parse(raw);
  const dir=REVIEW_DIR;
  const stat=checkReviewDirectory(dir);
  const now=Date.now();
  if(a.expiresAt<=now||a.expiresAt>now+3600000)throw Error('Approval expired or invalid');
  if(a.attachment)validatePdf(pdf,a.attachment);
  else if(pdf.length!==0)throw Error('Unexpected attachment bytes');
  // Do not mix with an already staged manual approval or orphan PDF.
  if(lstatSync(dir+'/'+a.id+'.json',{throwIfNoEntry:false})||lstatSync(dir+'/'+a.id+'.pdf',{throwIfNoEntry:false}))
    throw Error('Existing approval files; owner reconciliation required');
  if(a.attachment)publishOne(dir,a.id+'.pdf',pdf,stat.gid);
  // Manifest last: until it exists the mail service cannot dispatch this grant.
  if(a.expiresAt<=Date.now())throw Error('Approval expired before publication');
  publishOne(dir,a.id+'.json',Buffer.from(JSON.stringify(a),'utf8'),stat.gid);
}

// Separate root-owned receipt directory, readable by the existing CRM worker only.
// Publication failure leaves the protected approval intact, but no auto-dispatch
// eligibility. Never retry the grant or remove its reservation automatically.
export function publishOwnerDispatchReceipt(raw:unknown){
  if(process.getuid?.()!==0)throw Error('Root broker required');
  const a=reviewedSchema.parse(raw);
  const dir='/var/lib/mail-manager-owner-dispatch';
  const stat=checkReviewDirectory(dir);
  if((stat.mode&0o777)!==0o750)throw Error('Private receipt directory required');
  const now=Date.now();
  if(a.expiresAt<=now||a.expiresAt>now+3600000)throw Error('Approval expired or invalid');
  // Re-read the actual protected approval, not caller-provided metadata alone.
  const manifest=reviewedSchema.parse(JSON.parse(readRootFile(REVIEW_DIR+'/'+a.id+'.json',4096).toString('utf8')));
  if(JSON.stringify(manifest)!==JSON.stringify(a))throw Error('Published approval mismatch');
  if(a.attachment)validatePdf(readRootFile(REVIEW_DIR+'/'+a.id+'.pdf',MAX_PDF),a.attachment);
  const receipt={state:'staged',draftId:a.id,draftDigest:a.digest,expiresAt:a.expiresAt,attachment:a.attachment??null};
  publishOne(dir,a.id+'.json',Buffer.from(JSON.stringify(receipt),'utf8'),stat.gid);
}
