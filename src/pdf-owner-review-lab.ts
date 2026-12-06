// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline owner-review adapter. Trusted harness supplies fixture and independent digest.
// No MCP tool, HTTP route, real permit, network, storage or commercial approval.
import {createHmac,randomBytes} from 'node:crypto';
import {OwnerSessions} from './owner-review-session.ts';
import {EpochFencedPdfLab} from './pdf-epoch-fenced-lab.ts';
import {inspectSyntheticPdfReply} from './pdf-synthetic-integration-lab.ts';
import {pdfReferenceSchema,parsePdfReferenceUrl} from './pdf-reference-only.ts';
const deny=()=>Error('PDF owner laboratory review rejected.');
const hex=/^[a-f0-9]{64}$/;
type Pdf=Readonly<ReturnType<typeof pdfReferenceSchema.parse>>;
type Plan=Readonly<{reviewId:string;commitment:string;reference:Pdf;host:string;expectedSha256:string;expiresAt:number}>;
type Ledger=Pick<EpochFencedPdfLab,'issueSynthetic'|'consumeSynthetic'>;
type Lease=ReturnType<OwnerSessions['capturePdfLabSession']>;
type Issued=Readonly<{reviewId:string;nonce:string;binding:Parameters<Ledger['consumeSynthetic']>[2];review:Parameters<Ledger['consumeSynthetic']>[3];lease:Lease}>;
type Reply=Parameters<typeof inspectSyntheticPdfReply>[5];
export class PdfOwnerReviewLab{
  readonly #sessions:OwnerSessions;
  readonly #ledger:Ledger;
  readonly #clock:()=>number;
  readonly #key=randomBytes(32);
  #pending?:Plan;
  #issued?:Issued;
  #closed=false;
  constructor(sessions:OwnerSessions,ledger:Ledger,clock:()=>number=Date.now){
    this.#sessions=sessions;this.#ledger=ledger;this.#clock=clock;
  }
  close(){this.#issued=undefined;this.#pending=undefined;this.#closed=true;this.#key.fill(0);}
  // Called only by trusted local fixture preparation, not by MCP or browser fields.
  prepareSynthetic(raw:unknown,expectedSha256:string,expiresAt:number){
    try{
      const now=this.#clock();
      if(this.#closed||!Number.isSafeInteger(now)||now<0||!hex.test(expectedSha256)||!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt-now>300000)throw deny();
      const reference=Object.freeze(pdfReferenceSchema.parse(raw)),host=parsePdfReferenceUrl(reference.download_url).hostname;
      if(!/\.(?:test|invalid)$/.test(host)||reference.mime_type!=='application/pdf')throw deny();
      const reviewId=randomBytes(32).toString('hex');
      const commitment=createHmac('sha256',this.#key).update(JSON.stringify(['pdf-owner-lab-v1',reviewId,reference.download_url,reference.file_id,reference.mime_type,reference.file_name??null,host,expectedSha256,expiresAt])).digest('hex');
      this.#issued=undefined;
      this.#pending=Object.freeze({reviewId,commitment,reference,host,expectedSha256,expiresAt});
      return {reviewId,host,expectedSha256,expiresAt,syntheticOnly:true} as const;
    }catch{throw deny();}
  }
  #get(reviewId:string){
    const p=this.#pending,now=this.#clock();
    if(this.#closed||!p||p.reviewId!==reviewId||!Number.isSafeInteger(now)||now<0||now>=p.expiresAt)throw deny();
    return p;
  }
  review(token:unknown,reviewId:string){
    try{
      const p=this.#get(reviewId);
      const csrf=this.#sessions.issuePdfLabReview(token,{reviewId:p.reviewId,commitment:p.commitment},p.expiresAt);
      return {reviewId:p.reviewId,host:p.host,expectedSha256:p.expectedSha256,expiresAt:p.expiresAt,...csrf,syntheticOnly:true} as const;
    }catch{throw deny();}
  }
  decide(token:unknown,csrf:unknown,reviewId:string,decision:unknown){
    try{
      const p=this.#get(reviewId);
      if(decision!=='approve'&&decision!=='reject')throw deny();
      if(!this.#sessions.consume(token,csrf,{purpose:'pdf-lab-decide',decision,reviewId:p.reviewId,commitment:p.commitment}))throw deny();
      // Consume owner decision before issuing, even if ledger issuance fails.
      this.#pending=undefined;
      if(decision==='reject')return {decision:'reject',syntheticOnly:true} as const;
      const lease=this.#sessions.capturePdfLabSession(token);
      const binding={subject:'synthetic-owner',session:p.reviewId};
      const review={reviewed:true as const,host:p.host,expectedSha256:p.expectedSha256,expiresAt:Math.min(p.expiresAt,lease.deadline)};
      const nonce=this.#ledger.issueSynthetic(p.reference,binding,review);
      this.#issued=Object.freeze({reviewId:p.reviewId,nonce,binding,review,lease});
      // No nonce, binding or credentials leave this private adapter.
      return {decision:'approve',syntheticOnly:true,reviewId:p.reviewId,expiresAt:review.expiresAt} as const;
    }catch{throw deny();}
  }
  // Trusted in-process consumer only; no public route or network. An opaque review ID
  // is not a bearer credential. A production consumer must be independently authenticated.
  async inspect(reviewId:string,reference:unknown,reply:Reply){
    try{
      const p=this.#issued;
      if(this.#closed||!p||p.reviewId!==reviewId)throw deny();
      // Drop the private handoff before any asynchronous work. No retry.
      this.#issued=undefined;
      const active=()=>!this.#closed&&p.lease.active();
      if(!active())throw deny();
      const result=await inspectSyntheticPdfReply(this.#ledger,p.nonce,reference,p.binding,p.review,typeof reply==='function'?reply:async()=>reply,this.#clock,active);
      if(!active())throw deny();
      return result;
    }catch{throw deny();}
  }
}
