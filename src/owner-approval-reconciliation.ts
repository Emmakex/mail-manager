// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only reconciliation. Never recreates, removes or extends an approval.
import type {DatabaseSync} from 'node:sqlite';
import {constants,openSync,fstatSync,readFileSync,closeSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readConsumedDecision} from './owner-approval-publisher.ts';
import {reviewedSchema} from './reviewed-send.ts';
import {readReviewableDraft} from './owner-review-plans.ts';

type ManifestState='missing'|'exact'|'conflict';
function inspect(dir:string,uid:number,gid:number,id:string,digest:string,expiresAt:number):ManifestState{
  const d=lstatSync(dir);
  if(!d.isDirectory()||d.uid!==uid||d.gid!==gid||(d.mode&0o022)!==0)throw Error('Unsafe reviewed directory');
  try{lstatSync(join(dir,id+'.pdf'));return 'conflict';}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  let fd:number;
  try{fd=openSync(join(dir,id+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
  catch(e){return (e as NodeJS.ErrnoException).code==='ENOENT'?'missing':'conflict';}
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.uid!==uid||s.gid!==gid||s.nlink!==1||(s.mode&0o777)!==0o640||s.size<1||s.size>4096)return 'conflict';
    const bytes=readFileSync(fd);
    if(bytes.length!==s.size)return 'conflict';
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    const m=reviewedSchema.parse(JSON.parse(raw));
    if(JSON.stringify(m)!==raw||m.id!==id||m.digest!==digest||m.expiresAt!==expiresAt||m.attachment!==undefined)return 'conflict';
    return 'exact';
  }catch{return 'conflict';}finally{closeSync(fd);}
}
export function reconcileOwnerApproval(plans:DatabaseSync,ledger:DatabaseSync,raw:unknown,dir:string,uid:number,gid:number,now=Date.now()){
  if(plans===ledger)throw Error('Separate databases required');
  const {request,expiresAt}=readConsumedDecision(plans,raw,now);
  const manifest=inspect(dir,uid,gid,request.draftId,request.digest,expiresAt);
  const row=ledger.prepare('SELECT status,digest FROM drafts WHERE id=?').get(request.draftId);
  let draftState:'prepared'|'terminal'|'unavailable'='unavailable';
  if(row?.digest===request.digest){
    if(['sending','accepted','uncertain'].includes(String(row.status)))draftState='terminal';
    else try{if(readReviewableDraft(ledger,request.draftId).digest===request.digest)draftState='prepared';}catch{}
  }
  // An exact file is evidence of recorded authorization, not evidence of delivery.
  // Never authorize an automated retry from any result, including missing.
  return {id:request.draftId,digest:request.digest,expiresAt,manifest,draftState,expired:expiresAt<=now,retryAllowed:false as const};
}
