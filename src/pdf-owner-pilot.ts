// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private owner process: one selected reference, exact digest, browser decision,
// one dispatch. No default transport or host; no mail approval or storage.
import {createHmac,randomBytes} from 'node:crypto';
import type {OwnerSessions} from './owner-review-session.ts';
import {pdfReferenceSchema,parsePdfReferenceUrl} from './pdf-reference-only.ts';
import {parsePilotPermit,pilotDigestReceipt,type PilotPermit,type PilotDispatch} from './pdf-pilot-protocol.ts';
import {runAuthorizedSyntheticTask} from './pdf-synthetic-transport-lab.ts';
const deny=()=>Error('PDF pilot unavailable; do not retry.');
type Ref=Readonly<ReturnType<typeof pdfReferenceSchema.parse>>;
type Plan=Readonly<{reviewId:string;commitment:string;reference:Ref}>;
export class PdfOwnerPilot{
  readonly #sessions:OwnerSessions;
  readonly #permit:PilotPermit;
  readonly #dispatch:PilotDispatch;
  readonly #consumeOffer?:()=>void;
  readonly #key=randomBytes(32);
  #pending?:Plan;
  #used=false;
  #closed=false;
  constructor(sessions:OwnerSessions,permit:unknown,dispatch:PilotDispatch,consumeOffer?:()=>void){
    this.#sessions=sessions;this.#permit=parsePilotPermit(permit);this.#dispatch=dispatch;this.#consumeOffer=consumeOffer;
  }
  close(){this.#closed=true;this.#pending=undefined;this.#key.fill(0);}
  // Must only be reachable through the authenticated gateway's private peer boundary.
  offer(raw:unknown){
    try{
      if(this.#closed||this.#used)throw deny();
      this.#used=true; // Never replace a reference within this pilot instance.
      this.#consumeOffer?.();
      const permit=parsePilotPermit(this.#permit);
      const reference=Object.freeze(pdfReferenceSchema.parse(raw));
      if(reference.mime_type!=='application/pdf'||parsePdfReferenceUrl(reference.download_url).hostname!==permit.host)throw deny();
      const reviewId=randomBytes(32).toString('hex');
      const commitment=createHmac('sha256',this.#key).update(JSON.stringify(['pdf-pilot-v1',permit,reviewId,reference.download_url,reference.file_id,reference.mime_type,reference.file_name??null])).digest('hex');
      this.#pending=Object.freeze({reviewId,commitment,reference});
      return {reviewId,reviewPath:'/owner/pdf-review?reviewId='+reviewId,expiresAt:permit.expiresAt,syntheticOnly:false,destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
    }catch{throw deny();}
  }
  #get(reviewId:string){
    const p=this.#pending;
    if(this.#closed||!p||p.reviewId!==reviewId)throw deny();
    parsePilotPermit(this.#permit);return p;
  }
  review(token:unknown,reviewId:string){
    const p=this.#get(reviewId),permit=this.#permit;
    return {reviewId,host:permit.host,expectedSha256:permit.expectedSha256,expiresAt:permit.expiresAt,...this.#sessions.issuePdfPilotReview(token,{reviewId,commitment:p.commitment},permit.expiresAt),syntheticOnly:false} as const;
  }
  async decide(token:unknown,csrf:unknown,reviewId:string,decision:unknown){
    try{
      const p=this.#get(reviewId);
      if(decision!=='approve'&&decision!=='reject')throw deny();
      if(!this.#sessions.consume(token,csrf,{purpose:'pdf-pilot-decide',decision,reviewId,commitment:p.commitment}))throw deny();
      this.#pending=undefined;
      if(decision==='reject')return {decision:'reject',syntheticOnly:false} as const;
      const lease=this.#sessions.capturePdfLabSession(token);
      const expiresAt=Math.min(this.#permit.expiresAt,lease.deadline);
      const result=await runAuthorizedSyntheticTask(async(signal,check)=>{
        check();
        return pilotDigestReceipt.parse(await this.#dispatch({pilotId:this.#permit.pilotId,download_url:p.reference.download_url,host:this.#permit.host,expectedSha256:this.#permit.expectedSha256,expiresAt,mime:'application/pdf'},signal));
      },()=>!this.#closed&&lease.active(),expiresAt,Date.now,()=>{});
      if(result.sha256!==this.#permit.expectedSha256)throw deny();
      return {decision:'approve',syntheticOnly:false,result} as const;
    }catch{throw deny();}
  }
}
