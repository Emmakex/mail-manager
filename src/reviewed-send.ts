// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Local reviewed presentation. No URLs or caller-supplied paths.
import { createHash } from 'node:crypto';
import { constants,openSync,fstatSync,readFileSync,closeSync,lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import * as z from 'zod/v4';
import { checkApproval } from './outbox.ts';
import type { Draft } from './outbox.ts';
export const REVIEW_DIR='/etc/mail-manager/reviewed';
export const MAX_PDF=5*1024*1024;
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const reviewedSchema=z.strictObject({
  id:z.uuid(),digest:hash,expiresAt:z.number().int().positive(),format:z.literal('html-v1'),
  attachment:z.strictObject({filename:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.pdf$/),sha256:hash,size:z.number().int().min(5).max(MAX_PDF)}).optional()
});
export type ReviewedApproval=z.infer<typeof reviewedSchema>;
export type Presentation={html:string;attachment?:{filename:string;content:Buffer}};
export const sha256=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
export function validatePdf(bytes:Buffer,meta:NonNullable<ReviewedApproval['attachment']>){
  if(bytes.length!==meta.size||bytes.length>MAX_PDF||bytes.subarray(0,5).toString('ascii')!=='%PDF-'||sha256(bytes)!==meta.sha256)throw Error('Reviewed PDF mismatch');
  return {filename:meta.filename,content:bytes};
}
export function htmlBody(body:string){
  const escaped=body.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#202b36">'+escaped.split(/\n\n+/).map(p=>'<p>'+p.replace(/\r?\n/g,'<br>')+'</p>').join('')+'</div>';
}
export function approvedPresentation(raw:unknown,draft:Draft,readPdf:()=>Buffer,now=Date.now()):Presentation{
  const a=reviewedSchema.parse(raw);
  if(draft.thread&&a.attachment)throw Error('Reply attachments unavailable');
  checkApproval({id:a.id,digest:a.digest,expiresAt:a.expiresAt},draft.id,draft.digest,now);
  const html=htmlBody(draft.body);
  return a.attachment?{html,attachment:validatePdf(readPdf(),a.attachment)}:{html};
}
export function checkReviewDirectory(dir=REVIEW_DIR){
  for(const p of [dirname(dir),dir]){
    const s=lstatSync(p);
    if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)throw Error('Unsafe reviewed directory');
  }
  return lstatSync(dir);
}
export function readRootFile(path:string,limit:number){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==0||(s.mode&0o022)!==0||s.size<1||s.size>limit)throw Error('Unsafe reviewed file');
    const data=readFileSync(fd);
    if(data.length!==s.size||data.length>limit)throw Error('Reviewed file changed');
    return data;
  }finally{closeSync(fd);}
}
export function readReviewedPresentation(draft:Draft,dir=REVIEW_DIR){
  z.uuid().parse(draft.id);
  checkReviewDirectory(dir);
  const raw=JSON.parse(readRootFile(dir+'/'+draft.id+'.json',4096).toString('utf8'));
  return approvedPresentation(raw,draft,()=>readRootFile(dir+'/'+draft.id+'.pdf',MAX_PDF));
}
