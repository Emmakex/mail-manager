// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Browser-only second decision after successful private manifest publication.
// The trusted HTTP adapter supplies the exact published manifest, never the
// browser or MCP. Lost responses require receipt reconciliation, not retries.
import {createHash,randomBytes} from 'node:crypto';
import * as z from 'zod/v4';
import {reviewedSchema,type ReviewedApproval} from './reviewed-send.ts';
import {dispatchCommitment,signOwnerDispatch,ownerDispatchReceiptSchema,type OwnerDispatchEnvelope} from './owner-reviewed-dispatch.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {OwnerDispatchRecovery} from './owner-dispatch-recovery.ts';
const deny=()=>Error('Send decision unavailable; inspect exact receipt before further action.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
type Plan={id:string;manifest:ReviewedApproval;owner:string;commitment:string;expiresAt:number;recoveryId?:string};
const ownerHash=(token:unknown)=>createHash('sha256').update(hex.parse(token)).digest('hex');
export class OwnerDispatchPlans{
  readonly #sessions:OwnerSessions;
  readonly #read:OwnerDraftReader;
  readonly #transport:(grant:OwnerDispatchEnvelope)=>Promise<unknown>;
  readonly #key:Buffer;
  readonly #clock:()=>number;
  readonly #recovery?:OwnerDispatchRecovery;
  #plan?:Plan;
  #busy=false;
  #closed=false;
  constructor(sessions:OwnerSessions,read:OwnerDraftReader,transport:(grant:OwnerDispatchEnvelope)=>Promise<unknown>,key:Buffer,clock=Date.now,recovery?:OwnerDispatchRecovery){
    if(key.length!==32)throw deny();
    this.#sessions=sessions;this.#read=read;this.#transport=transport;this.#key=Buffer.from(key);this.#clock=clock;this.#recovery=recovery;
  }
  #require(token:unknown){
    if(this.#closed||!this.#sessions.authenticated(token))throw deny();return ownerHash(token);
  }
  #get(id:string,token:unknown){
    const owner=this.#require(token),p=this.#plan;
    if(!p||p.id!==hex.parse(id)||p.owner!==owner||p.expiresAt<=this.#clock()||this.#busy)throw deny();
    if(p.recoveryId&&this.#recovery?.available(p.manifest.id).recoveryId!==p.recoveryId)throw deny();
    return p;
  }
  async recover(id:string,token:unknown){
    this.#require(token);
    if(!this.#recovery?.matches(id))return null;
    const p=this.#recovery.available(id);
    return this.#offer(p.manifest,token,p.recoveryId,p.expiresAt,p.replyOnly);
  }
  async offer(raw:unknown,token:unknown){return this.#offer(raw,token);}
  async #offer(raw:unknown,token:unknown,recoveryId?:string,recoveryExpiry?:number,replyOnly=false){
    const owner=this.#require(token),manifest=reviewedSchema.parse(raw),now=this.#clock();
    if(this.#busy||manifest.expiresAt<=now||manifest.expiresAt-now>3600000)throw deny();
    const d=await this.#read(manifest.id);
    if(this.#require(token)!==owner||this.#busy||d.id!==manifest.id||d.digest!==manifest.digest||manifest.expiresAt<=this.#clock()||replyOnly&&!d.thread)throw deny();
    // At most one active browser plan; replacement does not authorize either.
    if(recoveryId&&this.#recovery?.available(manifest.id).recoveryId!==recoveryId)throw deny();
    const plan={id:randomBytes(32).toString('hex'),owner,manifest,commitment:dispatchCommitment(manifest),expiresAt:Math.min(manifest.expiresAt,this.#clock()+300000,recoveryExpiry??Infinity),recoveryId};
    this.#plan=plan;return {planId:plan.id,expiresAt:plan.expiresAt};
  }
  async preview(id:string,token:unknown){
    const p=this.#get(id,token),d=await this.#read(p.manifest.id);
    if(this.#get(id,token)!==p||d.id!==p.manifest.id||d.digest!==p.manifest.digest)throw deny();
    return {planId:id,expiresAt:p.expiresAt,manifest:p.manifest,from:d.from,to:d.to,subject:d.subject,body:d.body,...(d.thread?{thread:d.thread}:{}),
      csrf:this.#sessions.issue(token,{purpose:'mail-dispatch',planId:id,commitment:p.commitment},p.expiresAt)};
  }
  async dispatch(id:string,token:unknown,csrf:unknown){
    const p=this.#get(id,token),d=await this.#read(p.manifest.id);
    if(this.#get(id,token)!==p||d.id!==p.manifest.id||d.digest!==p.manifest.digest||
      !this.#sessions.consume(token,csrf,{purpose:'mail-dispatch',planId:id,commitment:p.commitment}))throw deny();
    const lease=this.#sessions.capturePdfLabSession(token);
    this.#plan=undefined;this.#busy=true;
    try{
      if(p.recoveryId){if(!this.#recovery)throw deny();this.#recovery.consume(p.manifest.id,p.recoveryId,p.commitment);}
      const grant=signOwnerDispatch(p.manifest,this.#key,this.#clock(),lease.deadline);
      if(!lease.active())throw deny();
      const r=ownerDispatchReceiptSchema.parse(await this.#transport(grant));
      if(r.id!==d.id||r.brand!==d.brand||r.leadId!==d.leadId||r.messageId!=='<'+d.id+'@'+d.from.split('@')[1]+'>')throw deny();
      return r;
    }finally{this.#busy=false;}
  }
  close(){this.#closed=true;this.#plan=undefined;this.#key.fill(0);}
}
