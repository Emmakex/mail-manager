// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// One reference first; independently reviewed destination before browser authorization.
import {createHmac,randomBytes} from 'node:crypto';
import type {OwnerSessions} from './owner-review-session.ts';
import {pdfReferenceSchema,parsePdfReferenceUrl} from './pdf-reference-only.ts';
import {parsePilotOffer,parsePilotPermit,pilotDigestReceipt,type PilotOffer,type PilotPermit,type PilotDispatch} from './pdf-pilot-protocol.ts';
import type {PdfReceiptWriter} from './pdf-pilot-receipts.ts';
import {runAuthorizedSyntheticTask} from './pdf-synthetic-transport-lab.ts';
const deny=()=>Error('PDF pilot unavailable; do not retry.');
type Ref=Readonly<ReturnType<typeof pdfReferenceSchema.parse>>;
type Plan=Readonly<{reviewId:string;host:string;reference:Ref}>;
export class PdfOwnerPilot{
  readonly #sessions:OwnerSessions;
  readonly #offer:PilotOffer;
  readonly #permitSource:()=>PilotPermit;
  readonly #dispatch:PilotDispatch;
  readonly #consumeOffer?:()=>void;
  readonly #observe?:(host:string)=>void;
  readonly #key=randomBytes(32);
  readonly #receipts?:PdfReceiptWriter;
  #pending?:Plan;
  #used=false;
  #closed=false;
  constructor(sessions:OwnerSessions,config:unknown,dispatch:PilotDispatch,consumeOffer?:()=>void,permitSource?:()=>PilotPermit,observe?:(host:string)=>void,receipts?:PdfReceiptWriter){
    this.#sessions=sessions;this.#dispatch=dispatch;this.#consumeOffer=consumeOffer;this.#observe=observe;this.#receipts=receipts;
    if(permitSource){this.#offer=parsePilotOffer(config);this.#permitSource=permitSource;}
    else{
      const p=parsePilotPermit(config);
      this.#offer=parsePilotOffer({pilotId:p.pilotId,expectedSha256:p.expectedSha256,expiresAt:p.expiresAt});
      this.#permitSource=()=>p;
    }
  }
  close(){this.#closed=true;this.#pending=undefined;this.#key.fill(0);}
  offer(raw:unknown){
    try{
      if(this.#closed||this.#used)throw deny();
      this.#used=true;this.#consumeOffer?.();
      const offer=parsePilotOffer(this.#offer),reference=Object.freeze(pdfReferenceSchema.parse(raw)),host=parsePdfReferenceUrl(reference.download_url).hostname;
      if(reference.mime_type!=='application/pdf'||/\.(?:test|invalid)$/.test(host))throw deny();
      const reviewId=randomBytes(32).toString('hex');
      this.#receipts?.create(reviewId,offer.expectedSha256,offer.expiresAt);
      this.#observe?.(host);
      this.#pending=Object.freeze({reviewId,host,reference});
      return {reviewId,reviewPath:'/owner/review?pdfReviewId='+reviewId,observedHostname:host,expiresAt:offer.expiresAt,syntheticOnly:false,destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
    }catch{throw deny();}
  }
  #get(reviewId:string){
    const p=this.#pending;
    if(this.#closed||!p||p.reviewId!==reviewId)throw deny();
    parsePilotOffer(this.#offer);return p;
  }
  #permit(p:Plan){
    const permit=parsePilotPermit(this.#permitSource());
    if(permit.host!==p.host||permit.pilotId!==this.#offer.pilotId||permit.expectedSha256!==this.#offer.expectedSha256||permit.expiresAt!==this.#offer.expiresAt)throw deny();
    return permit;
  }
  #commit(p:Plan,permit:PilotPermit){
    return createHmac('sha256',this.#key).update(JSON.stringify(['pdf-pilot-v2',permit,p.reviewId,p.reference.download_url,p.reference.file_id,p.reference.mime_type,p.reference.file_name??null])).digest('hex');
  }
  review(token:unknown,reviewId:string){
    const p=this.#get(reviewId),permit=this.#permit(p);
    return {reviewId,host:permit.host,address:permit.address,expectedSha256:permit.expectedSha256,expiresAt:permit.expiresAt,...this.#sessions.issuePdfPilotReview(token,{reviewId,commitment:this.#commit(p,permit)},permit.expiresAt),syntheticOnly:false} as const;
  }
  async decide(token:unknown,csrf:unknown,reviewId:string,decision:unknown){
    let started=false;
    try{
      const p=this.#get(reviewId),permit=this.#permit(p);
      if(decision!=='approve'&&decision!=='reject')throw deny();
      if(!this.#sessions.consume(token,csrf,{purpose:'pdf-pilot-decide',decision,reviewId,commitment:this.#commit(p,permit)}))throw deny();
      this.#pending=undefined;
      if(decision==='reject'){this.#receipts?.transition(reviewId,'rejected');return {decision:'reject',syntheticOnly:false} as const;}
      const lease=this.#sessions.capturePdfLabSession(token);
      const expiresAt=Math.min(permit.expiresAt,lease.deadline);
      this.#receipts?.transition(reviewId,'started');started=true;
      const result=await runAuthorizedSyntheticTask(async(signal,check)=>{
        check();
        return pilotDigestReceipt.parse(await this.#dispatch({pilotId:permit.pilotId,download_url:p.reference.download_url,host:permit.host,expectedSha256:permit.expectedSha256,expiresAt,mime:'application/pdf'},signal));
      },()=>!this.#closed&&lease.active(),expiresAt,Date.now,()=>{});
      if(result.sha256!==permit.expectedSha256)throw deny();
      this.#receipts?.transition(reviewId,'verified',result);
      return {decision:'approve',syntheticOnly:false,result} as const;
    }catch{if(started){try{this.#receipts?.transition(reviewId,'uncertain');}catch{/* Preserve the durable started/verified state. */}}throw deny();}
  }
}
