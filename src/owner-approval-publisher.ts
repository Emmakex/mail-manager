// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Narrow text-only approval publisher core. No SMTP, MCP, caller paths or attachments.
// Production transport must authenticate the dedicated owner service separately.
import type {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {constants,openSync,closeSync,writeFileSync,fchmodSync,fchownSync,fstatSync,fsyncSync,linkSync,unlinkSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import * as z from 'zod/v4';
import {readReviewableDraft} from './owner-review-plans.ts';
import {REVIEW_DIR,checkReviewDirectory,reviewedSchema,type ReviewedApproval} from './reviewed-send.ts';

const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const publishRequestSchema=z.strictObject({planId:hex,draftId:z.uuid(),digest:hex});
export type PublishRequest=z.infer<typeof publishRequestSchema>;
const DECISION_WINDOW=60000,APPROVAL_TTL=3600000;
const unavailable=()=>Error('Approval publication unavailable; reconcile existing record before retry');
type DecisionRow={draft_id:string;digest:string;decided_at:number;expires_at:number;plan_draft:string;plan_digest:string;plan_expires:number;state:string};

export function parsePublishRequest(bytes:Buffer):PublishRequest{
  if(bytes.length<1||bytes.length>4096)throw unavailable();
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const input=publishRequestSchema.parse(JSON.parse(text));
  // Canonical request: no extra fields, duplicate keys, alternate encodings or trailing data.
  if(JSON.stringify(input)!==text)throw unavailable();
  return input;
}

// The durable decision remains inspectable after the publication window.
// It does not itself authorize a retry or extend expiry.
export function readConsumedDecision(plans:DatabaseSync,raw:unknown,now=Date.now()){
  if(!Number.isSafeInteger(now))throw unavailable();
  const request=publishRequestSchema.parse(raw);
  const row=plans.prepare("SELECT a.draft_id,a.digest,a.decided_at,a.expires_at,p.draft_id AS plan_draft,p.digest AS plan_digest,p.expires_at AS plan_expires,p.state FROM owner_review_approvals a JOIN owner_review_plans p ON p.id=a.plan_id WHERE a.plan_id=?").get(request.planId) as DecisionRow|undefined;
  if(!row||row.state!=='consumed'||row.draft_id!==request.draftId||row.plan_draft!==request.draftId||row.digest!==request.digest||row.plan_digest!==request.digest||
    !Number.isSafeInteger(row.decided_at)||!Number.isSafeInteger(row.expires_at)||!Number.isSafeInteger(row.plan_expires)||
    row.decided_at>now||row.decided_at>=row.plan_expires||
    row.expires_at!==row.decided_at+APPROVAL_TTL)throw unavailable();
  return {request,decidedAt:row.decided_at,expiresAt:row.expires_at};
}

export function readPublicationCandidate(plans:DatabaseSync,ledger:DatabaseSync,raw:unknown,now=Date.now()):ReviewedApproval{
  if(plans===ledger)throw unavailable();
  const {request,decidedAt,expiresAt}=readConsumedDecision(plans,raw,now);
  if(now-decidedAt>=DECISION_WINDOW||expiresAt<=now)throw unavailable();
  const draft=readReviewableDraft(ledger,request.draftId);
  if(draft.digest!==request.digest)throw unavailable();
  return reviewedSchema.parse({id:draft.id,digest:draft.digest,expiresAt,format:'html-v1'});
}

// Internal filesystem primitive. Directory/owner come only from trusted local
// configuration, never the request. Production entry fixes both to root values.
export function writeExclusiveTextManifest(dir:string,owner:number,group:number,raw:unknown){
  const manifest=reviewedSchema.parse(raw);
  if(manifest.attachment!==undefined||process.getuid?.()!==owner)throw unavailable();
  const directory=lstatSync(dir);
  if(!directory.isDirectory()||directory.uid!==owner||directory.gid!==group||(directory.mode&0o022)!==0)throw unavailable();
  const target=join(dir,manifest.id+'.json'),pdf=join(dir,manifest.id+'.pdf');
  // Do not mix with a previous CLI approval or orphaned attachment.
  for(const path of [target,pdf]){
    try{lstatSync(path);throw unavailable();}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  const temp=join(dir,'.approval-'+randomBytes(32).toString('hex'));
  let fd:number|undefined,created=false;
  try{
    fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);created=true;
    const initial=fstatSync(fd);
    if(!initial.isFile()||initial.uid!==owner||initial.nlink!==1)throw unavailable();
    if(initial.gid!==group)fchownSync(fd,owner,group);
    fchmodSync(fd,0o640);
    writeFileSync(fd,JSON.stringify(manifest),{encoding:'utf8'});
    fsyncSync(fd);closeSync(fd);fd=undefined;
    // Atomic no-overwrite publication; existing target survives every replay.
    linkSync(temp,target);
    const dirFd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{fsyncSync(dirFd);}finally{closeSync(dirFd);}
  }finally{
    if(fd!==undefined)closeSync(fd);
    if(created)unlinkSync(temp);
  }
  return {id:manifest.id,digest:manifest.digest,expiresAt:manifest.expiresAt,approved:true as const,sent:false as const};
}

export function publishRootTextApproval(plans:DatabaseSync,ledger:DatabaseSync,raw:unknown){
  if(process.getuid?.()!==0)throw unavailable();
  const dir=checkReviewDirectory();
  const manifest=readPublicationCandidate(plans,ledger,raw);
  // Production directory is fixed; no arbitrary path or bytes can cross the boundary.
  return writeExclusiveTextManifest(REVIEW_DIR,0,dir.gid,manifest);
}
