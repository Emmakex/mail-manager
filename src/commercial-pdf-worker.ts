// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline private dispatch/worker candidate. No socket listener, live downloader,
// public MCP registration, approval publication or SMTP. A deployment must
// independently authenticate Unix peers and provision a dedicated ephemeral key.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import {commercialPdfBindingSchema,type CommercialPdfBinding} from './commercial-pdf-stage.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
import {validatePdf} from './reviewed-send.ts';
import type {PdfDownloadProgress} from './chatgpt-pdf-download.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const referenceSchema=z.string().min(1).max(8192).refine(v=>!/[\x00-\x1f\x7f]/.test(v));
const payloadSchema=z.strictObject({purpose:z.literal('commercial-pdf-worker-v1'),binding:commercialPdfBindingSchema,
  referenceCommitment:hex,reference:referenceSchema,deadline:z.number().int().positive()});
const requestSchema=z.strictObject({payload:payloadSchema,mac:hex});
const receiptSchema=z.strictObject({reviewId:hex,draftId:z.uuid(),draftDigest:hex,
  attachment:commercialPdfBindingSchema.shape.attachment,expiresAt:z.number().int().positive(),
  attachmentStored:z.literal(true),approvalCreated:z.literal(false),sent:z.literal(false)});
type Payload=z.infer<typeof payloadSchema>;
export type CommercialStorageRequest=z.infer<typeof requestSchema>;
export type CommercialStorageReceipt=z.infer<typeof receiptSchema>;
const deny=()=>Error('Commercial PDF storage unavailable; reconcile before retry.');
export function commercialReferenceCommitment(raw:unknown){
  return createHash('sha256').update(JSON.stringify(['commercial-pdf-reference-v1',referenceSchema.parse(raw)])).digest('hex');
}
function mac(key:Buffer,payload:Payload){
  if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
  return createHmac('sha256',key).update(JSON.stringify(['commercial-pdf-worker-v1',payload])).digest('hex');
}
function checkTime(p:Payload,now:number,active:()=>boolean){
  if(!Number.isSafeInteger(now)||now<0||now>=p.deadline||p.deadline>p.binding.expiresAt||
     p.deadline-now>600000||!active())throw deny();
}
function exactReceipt(raw:unknown,b:CommercialPdfBinding){
  const r=receiptSchema.parse(raw);
  if(r.reviewId!==b.reviewId||r.draftId!==b.draftId||r.draftDigest!==b.draftDigest||
    r.expiresAt!==b.expiresAt||JSON.stringify(r.attachment)!==JSON.stringify(b.attachment))throw deny();
  return r;
}
type PrivateDispatch=(request:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>;
// The trusted owner-side caller supplies the original selected reference and
// current session. Claim is durable and consumed before dispatch, never retried.
// The owner token is not exported to the worker or persisted in its database.
export async function dispatchCommercialStorage(consent:CommercialPdfConsent,raw:unknown,reference:unknown,token:unknown,
  key:Buffer,dispatch:PrivateDispatch,clock=Date.now,maxDeadline?:number){
  const input=z.strictObject({binding:commercialPdfBindingSchema,referenceCommitment:hex}).parse(raw);
  const ref=referenceSchema.parse(reference);
  if(commercialReferenceCommitment(ref)!==input.referenceCommitment||!Buffer.isBuffer(key)||key.length!==32)throw deny();
  if(maxDeadline!==undefined&&(!Number.isSafeInteger(maxDeadline)||maxDeadline<=clock()))throw deny();
  const grant=await consent.claim(input,token);
  const payload=payloadSchema.parse({purpose:'commercial-pdf-worker-v1',binding:grant.binding,
    referenceCommitment:grant.referenceCommitment,reference:ref,deadline:Math.min(grant.deadline,maxDeadline??grant.deadline)});
  checkTime(payload,clock(),grant.active);
  // One dispatch attempt; any loss after the claim requires reconciliation.
  const response=await dispatch({payload,mac:mac(key,payload)},grant.active);
  checkTime(payload,clock(),grant.active);
  return exactReceipt(response,payload.binding);
}
type WorkerProgress=PdfDownloadProgress|'claimed'|'permit'|'download-size'|'validate-pdf'|'fresh-draft'|'stage-package'|'persist-receipt'|'stored';
type Load=(reference:string,binding:CommercialPdfBinding,deadline:number,active:()=>boolean,progress:(phase:WorkerProgress)=>void)=>Promise<Buffer>;
type Stage=(binding:CommercialPdfBinding,bytes:Buffer,now:number)=>unknown;
// This independent worker state belongs to a distinct storage identity. The
// private channel is not implemented here. HMAC authenticates the exact request,
// not the peer or a provider; a future broker must also enforce peer identity.
export class CommercialStorageWorker{
  readonly #db:DatabaseSync;
  readonly #key:Buffer;
  readonly #read:OwnerDraftReader;
  readonly #load:Load;
  readonly #stage:Stage;
  readonly #clock:()=>number;
  #busy=false;
  constructor(db:DatabaseSync,key:Buffer,read:OwnerDraftReader,load:Load,stage:Stage,clock=Date.now){
    if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
    this.#db=db;this.#key=Buffer.from(key);this.#read=read;this.#load=load;this.#stage=stage;this.#clock=clock;
    db.exec("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS commercial_pdf_worker_receipts(review_id TEXT PRIMARY KEY, commitment TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('claimed','stored')), receipt TEXT, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS commercial_pdf_worker_progress(review_id TEXT PRIMARY KEY, phase TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;");
  }
  async execute(raw:unknown,active:()=>boolean){
    const req=requestSchema.parse(raw),p=req.payload,b=p.binding;
    if(!timingSafeEqual(Buffer.from(req.mac,'hex'),Buffer.from(mac(this.#key,p),'hex'))||
      commercialReferenceCommitment(p.reference)!==p.referenceCommitment||this.#busy)throw deny();
    const check=()=>checkTime(p,this.#clock(),active);
    const fresh=async()=>{check();const d=await this.#read(b.draftId);check();if(d.id!==b.draftId||d.digest!==b.draftDigest)throw deny();};
    check();this.#busy=true;
    let bytes:Buffer|undefined;
    try{
      await fresh();
      const committed=createHash('sha256').update(JSON.stringify(['commercial-pdf-worker-receipt-v1',b,p.referenceCommitment,p.deadline])).digest('hex');
      // Burn the worker-side grant before requesting any bytes. No reference,
      // MAC or credential is stored. Claimed without receipt means uncertain.
      const claimed=this.#db.prepare("INSERT INTO commercial_pdf_worker_receipts VALUES(?,?,'claimed',NULL,?) ON CONFLICT DO NOTHING").run(b.reviewId,committed,this.#clock());
      if(claimed.changes!==1)throw deny();
      // Persist fixed phase names only. A crash or rejected transfer retains
      // the last reached checkpoint without exposing a URL, bytes or errors.
      const progress=(phase:WorkerProgress)=>{
        this.#db.prepare("INSERT INTO commercial_pdf_worker_progress VALUES(?,?,?) ON CONFLICT(review_id) DO UPDATE SET phase=excluded.phase,updated_at=excluded.updated_at").run(b.reviewId,phase,this.#clock());
      };
      progress('claimed');check();
      progress('permit');
      bytes=await this.#load(p.reference,structuredClone(b),p.deadline,active,progress);
      progress('validate-pdf');
      check();if(!Buffer.isBuffer(bytes))throw deny();
      validatePdf(bytes,b.attachment);
      progress('fresh-draft');await fresh();
      check();
      progress('stage-package');
      const receipt=exactReceipt(this.#stage(structuredClone(b),bytes,this.#clock()),b);
      progress('persist-receipt');
      const stored=this.#db.prepare("UPDATE commercial_pdf_worker_receipts SET state='stored',receipt=?,updated_at=? WHERE review_id=? AND commitment=? AND state='claimed'").run(JSON.stringify(receipt),this.#clock(),b.reviewId,committed);
      if(stored.changes!==1)throw deny();
      // Receipt is authoritative even if this advisory checkpoint cannot write.
      try{progress('stored');}catch{/* stored receipt remains authoritative */}
      return receipt;
    }finally{if(Buffer.isBuffer(bytes))bytes.fill(0);this.#busy=false;}
  }
  // Internal reconciliation only, not a public MCP tool. Absence of a receipt
  // is never a reason to retry an owner-side claim.
  receipt(reviewId:unknown){
    const row=this.#db.prepare("SELECT state,receipt FROM commercial_pdf_worker_receipts WHERE review_id=?").get(hex.parse(reviewId));
    if(!row)return {state:'not_found' as const};
    if(row.state==='claimed'&&row.receipt===null)return {state:'uncertain' as const};
    if(row.state!=='stored'||typeof row.receipt!=='string')throw deny();
    return {state:'stored' as const,receipt:receiptSchema.parse(JSON.parse(row.receipt))};
  }
}
