// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Owner-side integration candidate. The selected private reference enters only
// through a trusted in-process intake, never through an HTTP form or query.
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import {dispatchCommercialStorage,type CommercialStorageRequest} from './commercial-pdf-worker.ts';
import {checkCommercialStoragePermit,parseCommercialStoragePermit,type CommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
const deny=()=>Error('Commercial PDF offer unavailable; reconcile before retry.');
export class CommercialPdfStorageFlow{
  readonly #permit:CommercialStoragePermit;
  readonly #consent:CommercialPdfConsent;
  readonly #sessions:OwnerSessions;
  readonly #key:Buffer;
  readonly #dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>;
  readonly #clock:()=>number;
  #reference?:string;
  #state:'empty'|'offered'|'started'|'authorized'|'closed'='empty';
  constructor(raw:unknown,consent:CommercialPdfConsent,sessions:OwnerSessions,key:Buffer,dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>,clock=Date.now){
    this.#permit=parseCommercialStoragePermit(raw,clock());this.#consent=consent;this.#sessions=sessions;
    if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
    this.#key=Buffer.from(key);this.#dispatch=dispatch;this.#clock=clock;
  }
  #check(id:string,token:unknown){
    if(id!==this.#permit.binding.reviewId||!this.#sessions.authenticated(token)||!this.#reference)throw deny();
    return checkCommercialStoragePermit(this.#permit,this.#reference,this.#permit.binding,this.#permit.expiresAt,this.#clock());
  }
  #close(){this.#state='closed';this.#reference=undefined;this.#key.fill(0);}
  close(){this.#close();}
  // Called only by trusted private intake. At most one offer per instance.
  offer(reference:string){
    if(this.#state!=='empty')throw deny();
    checkCommercialStoragePermit(this.#permit,reference,this.#permit.binding,this.#permit.expiresAt,this.#clock());
    this.#reference=reference;this.#state='offered';
    return {reviewId:this.#permit.binding.reviewId,reviewPath:'/owner/pdf-storage-start?reviewId='+this.#permit.binding.reviewId,expiresAt:this.#permit.expiresAt};
  }
  previewStart(id:string,token:unknown){
    if(this.#state!=='offered')throw deny();
    const p=this.#check(id,token);
    return {binding:p.binding,host:p.host,address:p.address,expiresAt:p.expiresAt,
      csrf:this.#sessions.issue(token,{purpose:'pdf-storage-begin',reviewId:id},p.expiresAt)};
  }
  async start(id:string,token:unknown,csrf:unknown){
    if(this.#state!=='offered')throw deny();
    const p=this.#check(id,token);
    if(!this.#sessions.consume(token,csrf,{purpose:'pdf-storage-begin',reviewId:id}))throw deny();
    this.#state='started';
    try{await this.#consent.begin({binding:p.binding,referenceCommitment:p.referenceCommitment},token);this.#check(id,token);}
    catch{this.#close();throw deny();}
  }
  async review(id:string,token:unknown){
    if(this.#state!=='started')throw deny();
    const p=this.#check(id,token),r=await this.#consent.review(id,token);
    this.#check(id,token);
    return {...r,target:{host:p.host,address:p.address,expiresAt:p.expiresAt}};
  }
  async decide(id:string,token:unknown,csrf:unknown,decision:unknown){
    if(this.#state!=='started')throw deny();
    this.#check(id,token);
    const r=await this.#consent.decide(id,token,csrf,decision);
    if(r.state==='rejected')this.#close();
    else this.#state='authorized';
    return r;
  }
  async store(id:string,token:unknown){
    if(this.#state!=='authorized')throw deny();
    const p=this.#check(id,token),reference=this.#reference!;
    this.#state='closed';this.#reference=undefined;
    try{return await dispatchCommercialStorage(this.#consent,{binding:p.binding,referenceCommitment:p.referenceCommitment},
      reference,token,this.#key,this.#dispatch,this.#clock,p.expiresAt);}
    finally{this.#key.fill(0);}
  }
}
