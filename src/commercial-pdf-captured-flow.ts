// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline owner-side candidate. Capture one exact reference before selecting a
// destination. Never resolve DNS, fetch, persist the signed URL or grant egress.
// A trusted, separately authorized operator must provision the exact permit.
import * as z from 'zod/v4';
import {commercialPdfOfferInput,commercialPdfOfferReceipt} from './commercial-pdf-intake-tool.ts';
import {commercialPdfBindingSchema} from './commercial-pdf-stage.ts';
import {commercialReferenceCommitment,type CommercialStorageRequest} from './commercial-pdf-worker.ts';
import {parsePdfReferenceUrl} from './pdf-reference-only.ts';
import {parseCommercialStoragePermit,checkCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import {CommercialPdfStorageFlow} from './commercial-pdf-storage-flow.ts';
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import type {OwnerSessions} from './owner-review-session.ts';
const deny=()=>Error('Commercial PDF capture unavailable; reconcile before retry.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const commercialPdfCapturePolicy=z.strictObject({
  purpose:z.literal('commercial-pdf-capture-v1'),
  binding:commercialPdfBindingSchema,
  expiresAt:z.number().int().positive()
});
export const commercialPdfCaptureReceipt=z.strictObject({
  reviewId:hex,referenceHost:z.string().min(1).max(253),referenceCommitment:hex,
  expiresAt:z.number().int().positive(),destinationPending:z.literal(true),
  bytesRetrieved:z.literal(false),attachmentStored:z.literal(false),
  approvalCreated:z.literal(false),sent:z.literal(false),provenanceVerified:z.literal(false)
});
export type CommercialPdfCaptureReceipt=z.infer<typeof commercialPdfCaptureReceipt>;
export function parseCommercialPdfCapturePolicy(raw:unknown,now:number){
  const p=commercialPdfCapturePolicy.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||p.expiresAt<=now||p.expiresAt-now>900000||
     p.expiresAt>p.binding.expiresAt||p.binding.expiresAt-now>3600000)throw deny();
  return p;
}
export class CommercialPdfCapturedFlow{
  readonly #policy:z.infer<typeof commercialPdfCapturePolicy>;
  readonly #consent:CommercialPdfConsent;
  readonly #sessions:OwnerSessions;
  readonly #key:Buffer;
  readonly #dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>;
  readonly #burn:()=>void;
  readonly #clock:()=>number;
  #state:'empty'|'captured'|'bound'|'closed'='empty';
  #reference?:string;
  #timer?:ReturnType<typeof setTimeout>;
  #flow?:CommercialPdfStorageFlow;
  constructor(raw:unknown,consent:CommercialPdfConsent,sessions:OwnerSessions,key:Buffer,
    dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>,burn:()=>void,clock=Date.now){
    this.#policy=parseCommercialPdfCapturePolicy(raw,clock());this.#consent=consent;this.#sessions=sessions;
    if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
    this.#key=Buffer.from(key);this.#dispatch=dispatch;this.#burn=burn;this.#clock=clock;
    this.#timer=setTimeout(()=>this.close(),this.#policy.expiresAt-clock());this.#timer.unref();
  }
  #check(){
    if(this.#state==='closed'||this.#clock()>=this.#policy.expiresAt){this.close();throw deny();}
    return parseCommercialPdfCapturePolicy(this.#policy,this.#clock());
  }
  capture(raw:unknown):CommercialPdfCaptureReceipt{
    const p=this.#check();
    if(this.#state!=='empty')throw deny();
    const r=commercialPdfOfferInput.parse(raw),b=p.binding;
    if(r.draftId!==b.draftId||r.draftDigest!==b.draftDigest||
      r.pdf.mime_type!=='application/pdf'||r.pdf.file_name!==b.attachment.filename)throw deny();
    const host=parsePdfReferenceUrl(r.pdf.download_url).hostname;
    if(/\.(?:test|invalid)$/.test(host))throw deny();
    const receipt=commercialPdfCaptureReceipt.parse({reviewId:b.reviewId,referenceHost:host,
      referenceCommitment:commercialReferenceCommitment(r.pdf.download_url),expiresAt:p.expiresAt,
      destinationPending:true,bytesRetrieved:false,attachmentStored:false,
      approvalCreated:false,sent:false,provenanceVerified:false});
    // A durable operator-provided marker burns this one capture. A process
    // restart cannot be used to replace the reference under the same review.
    try{this.#burn();}catch{this.close();throw deny();}
    this.#reference=r.pdf.download_url;this.#state='captured';
    return receipt;
  }
  // Trusted private provisioning only. Never expose this to MCP or accept a
  // permit from a public HTTP body. Caller must enforce independent approval,
  // root ownership, exact IP pinning and worker credential provisioning.
  bindReviewedPermit(raw:unknown){
    const p=this.#check();
    if(this.#state!=='captured'||!this.#reference)throw deny();
    const reference=this.#reference,permit=parseCommercialStoragePermit(raw,this.#clock());
    if(permit.expiresAt>p.expiresAt)throw deny();
    checkCommercialStoragePermit(permit,reference,p.binding,permit.expiresAt,this.#clock());
    try{
      const flow=new CommercialPdfStorageFlow(permit,this.#consent,this.#sessions,this.#key,this.#dispatch,this.#clock);
      this.#flow=flow;
      const receipt=commercialPdfOfferReceipt.parse({...flow.offer(reference),attachmentStored:false,approvalCreated:false,sent:false});
      this.#state='bound';this.#reference=undefined;this.#key.fill(0);
      return receipt;
    }catch{this.close();throw deny();}
  }
  #get(){this.#check();if(this.#state!=='bound'||!this.#flow)throw deny();return this.#flow;}
  previewStart(id:string,token:unknown){return this.#get().previewStart(id,token);}
  start(id:string,token:unknown,csrf:unknown){return this.#get().start(id,token,csrf);}
  review(id:string,token:unknown){return this.#get().review(id,token);}
  decide(id:string,token:unknown,csrf:unknown,decision:unknown){return this.#get().decide(id,token,csrf,decision);}
  async store(id:string,token:unknown){
    const flow=this.#get();
    const receipt=await flow.store(id,token);this.close();return receipt;
  }
  close(){this.#state='closed';this.#reference=undefined;this.#flow?.close();this.#flow=undefined;
    this.#key.fill(0);if(this.#timer)clearTimeout(this.#timer);this.#timer=undefined;}
}
