// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Trusted HTTP adapter core, no public listener. Resolve the real server-side
// session; do not accept caller-supplied identity, signature, PDF or draft body.
import type {OwnerReviewController} from './owner-review-controller.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {BrokerReceipt} from './owner-review-wire.ts';
import type {OwnerGrant} from './owner-review-grant.ts';
import type {ReviewedApproval} from './reviewed-send.ts';
import {submitOwnerReview} from './owner-review-ipc.ts';

const MAX_FORM=1024;
type Stage=(grant:OwnerGrant,signature:string,pdf:Buffer)=>Promise<BrokerReceipt>;
type Attachment=NonNullable<ReviewedApproval['attachment']>;
export function parseReviewForm(contentType:unknown,body:Buffer){
 if(typeof contentType!=='string'||!/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(contentType)||
    body.length===0||body.length>MAX_FORM)throw Error('Invalid review form');
 const raw=body.toString('utf8');
 // Reject malformed escapes instead of silently normalizing them.
 if(!/^[\x20-\x7e]*$/.test(raw)||/%(?![0-9A-Fa-f]{2})/.test(raw))throw Error('Invalid review encoding');
 const entries=[...new URLSearchParams(raw)];
 const data:Record<string,string>=Object.create(null);
 for(const [key,value] of entries){
  if(!['csrf','confirm'].includes(key)||Object.hasOwn(data,key))throw Error('Unexpected or duplicate review field');
  data[key]=value;
 }
 return data;
}

export class OwnerReviewAdapter{
 private readonly controller:OwnerReviewController;
 private readonly sessions:OwnerSessions;
 private readonly stage:Stage;
 constructor(controller:OwnerReviewController,sessions:OwnerSessions,stage:Stage=submitOwnerReview){
  this.controller=controller;this.sessions=sessions;this.stage=stage;
 }
 // Only a trusted draft selector and verified attachment resolver may call
 // open. Never route arbitrary browser JSON or file paths here.
 open(cookie:unknown,draftId:string,attachment:Attachment|null,pdf:Buffer){
  return this.controller.open(this.sessions.resolve(cookie),draftId,attachment,pdf);
 }
 document(cookie:unknown,reviewId:string){
  return this.controller.document(this.sessions.resolve(cookie),reviewId);
 }
 async decide(cookie:unknown,reviewId:string,request:{
  method:string;origin:string;action:'approve'|'reject';contentType:unknown;body:Buffer;
 }){
  const session=this.sessions.resolve(cookie);
  const decision=this.controller.decide(session,reviewId,{method:request.method,origin:request.origin,
   action:request.action,body:parseReviewForm(request.contentType,request.body)});
  if(decision.decision==='rejected')return {state:'rejected' as const};
  // Controller consumes its challenge before this handoff. No retries on
  // socket error; the browser never receives the grant, signature or bytes.
  const receipt=await this.stage(decision.grant,decision.signature,decision.pdf);
  return {state:receipt.state,draftId:receipt.draftId,expiresAt:receipt.expiresAt};
 }
}
