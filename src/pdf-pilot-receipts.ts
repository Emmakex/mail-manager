// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Redacted persistent one-shot digest receipts; never persist references or PDF bytes.
import {constants,openSync,closeSync,readSync,writeFileSync,fstatSync,lstatSync,fsyncSync,fchmodSync,linkSync,renameSync,unlinkSync,readdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import * as z from 'zod/v4';
import {pilotDigestReceipt,type PilotDigestReceipt} from './pdf-pilot-protocol.ts';

export const PDF_RECEIPTS='/var/lib/mail-manager-pdf-receipts';
const LIMIT=2048,MAX_RECORDS=1024,hex=z.string().regex(/^[a-f0-9]{64}$/);
const base={reviewId:hex,expectedSha256:hex,expiresAt:z.number().int().positive(),updatedAt:z.number().int().nonnegative()};
const record=z.discriminatedUnion('state',[
  z.strictObject({...base,state:z.literal('pending')}),
  z.strictObject({...base,state:z.literal('started')}),
  z.strictObject({...base,state:z.literal('rejected')}),
  z.strictObject({...base,state:z.literal('uncertain')}),
  z.strictObject({...base,state:z.literal('verified'),digest:pilotDigestReceipt})
]).refine(r=>r.state!=='verified'||r.expectedSha256===r.digest.sha256);
type Record=z.infer<typeof record>;
type NewState='started'|'rejected'|'uncertain'|'verified';
const unavailable=()=>Error('PDF receipt unavailable.');
export type PdfReceiptWriter={create:(reviewId:string,expectedSha256:string,expiresAt:number)=>void;transition:(reviewId:string,state:NewState,digest?:PilotDigestReceipt)=>void};
export type PdfReceiptReader=(reviewId:string)=>unknown;
function fileName(id:unknown){return hex.parse(id)+'.json';}
function dirMeta(path:string){
  const s=lstatSync(path);
  if(!s.isDirectory()||s.uid<=0||s.gid<=0||(s.mode&0o7777)!==0o2710)throw unavailable();
  return s;
}
function read(path:string,id:string):Record|undefined{
  const d=dirMeta(path);
  let fd:number;
  try{fd=openSync(join(path,fileName(id)),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw unavailable();}
  const b=Buffer.alloc(LIMIT+1);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==d.uid||s.gid!==d.gid||s.nlink!==1||(s.mode&0o777)!==0o640||s.size<1||s.size>LIMIT)throw unavailable();
    let n=0;
    while(n<=LIMIT){const k=readSync(fd,b,n,b.length-n,null);if(!k)break;n+=k;}
    if(n!==s.size||n>LIMIT)throw unavailable();
    const r=record.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n))));
    if(r.reviewId!==id)throw unavailable();return r;
  }finally{b.fill(0);closeSync(fd);}
}
function syncDir(path:string){const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}}
function persist(path:string,r:Record,initial:boolean){
  const d=dirMeta(path);
  if(d.uid!==process.getuid?.())throw unavailable();
  const data=JSON.stringify(record.parse(r));
  if(Buffer.byteLength(data)>LIMIT)throw unavailable();
  const tmp=join(path,'.'+randomBytes(16).toString('hex')+'.tmp'),target=join(path,fileName(r.reviewId));
  const fd=openSync(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{
    try{fchmodSync(fd,0o640);const s=fstatSync(fd);if(s.uid!==d.uid||s.gid!==d.gid)throw unavailable();writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
    if(initial){linkSync(tmp,target);unlinkSync(tmp);}else renameSync(tmp,target);
    syncDir(path);
  }finally{try{unlinkSync(tmp);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
}
export function createPdfReceiptWriter(path=PDF_RECEIPTS,now=Date.now):PdfReceiptWriter{
  const d=dirMeta(path);
  if(d.uid!==process.getuid?.()||d.gid===process.getgid?.())throw unavailable();
  return {
    create(reviewId,expectedSha256,expiresAt){
      // No automatic deletion; capacity exhaustion fails closed before dispatch.
      if(readdirSync(path).length>=MAX_RECORDS||expiresAt<=now())throw unavailable();
      persist(path,record.parse({reviewId,expectedSha256,expiresAt,updatedAt:now(),state:'pending'}),true);
    },
    transition(reviewId,state,digest){
      const previous=read(path,reviewId);
      if(!previous||!(previous.state==='pending'&&(state==='started'||state==='rejected')||previous.state==='started'&&(state==='verified'||state==='uncertain')))throw unavailable();
      if(state==='started'&&previous.expiresAt<=now())throw unavailable();
      const next=record.parse({reviewId,expectedSha256:previous.expectedSha256,expiresAt:previous.expiresAt,updatedAt:now(),state,...(state==='verified'?{digest}: {})});
      persist(path,next,false);
    }
  };
}
export function createPdfReceiptReader(path=PDF_RECEIPTS,now=Date.now):PdfReceiptReader{
  return id=>{
    const d=dirMeta(path);
    if(d.uid===process.getuid?.()||!process.getgroups?.().includes(d.gid))throw unavailable();
    const r=read(path,id);
    if(!r)return {reviewId:hex.parse(id),state:'not_found',bytesRetrieved:null,integrityVerified:false};
    const state=r.state==='pending'&&r.expiresAt<=now()?'expired':r.state==='started'&&r.expiresAt<=now()?'uncertain':r.state;
    const verified=r.state==='verified';
    return {reviewId:r.reviewId,state,expectedSha256:r.expectedSha256,expiresAt:r.expiresAt,updatedAt:r.updatedAt,
      integrityVerified:verified,bytesRetrieved:verified?true:r.state==='started'||r.state==='uncertain'?null:false,
      ...(r.state==='verified'?{sha256:r.digest.sha256,size:r.digest.size,mime:r.digest.mime}:{}),
      provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false};
  };
}
