// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Reusable owner-side intake. Signed reference stays in memory; only exact
// redacted policy/receipt and one-use history are persisted. No direct DNS,
// downloads, SMTP, root commands or approval publication in this controller.
import {randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {commercialPdfOfferInput} from './commercial-pdf-intake-tool.ts';
import {commercialPdfCapturePolicy,CommercialPdfCapturedFlow,parseCommercialPdfCapturePolicy,type CommercialPdfCaptureReceipt} from './commercial-pdf-captured-flow.ts';
import {commercialReferenceCommitment,type CommercialStorageRequest} from './commercial-pdf-worker.ts';
import {CommercialPdfReadyLease} from './commercial-pdf-private-handoff.ts';
import {previewOwnerPdfDestination,authorizeOwnerPdfDestination} from './commercial-pdf-owner-destination.ts';
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
import type {CommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import type {OwnerPdfDestinationApi} from './owner-review-http.ts';
import type {createPermanentPdfClient,previewPermanentPdfDestination,closePermanentPdfReview} from './commercial-pdf-permanent-client.ts';
import type * as z from 'zod/v4';
const deny=()=>Error('Commercial PDF operation unavailable; reconcile before retry.');
type Policy=z.infer<typeof commercialPdfCapturePolicy>;
type Inputs=Parameters<typeof previewOwnerPdfDestination>[2];
type Pending={inputs:Inputs;address:string};
type Active={policy:Policy;receipt:CommercialPdfCaptureReceipt;flow:CommercialPdfCapturedFlow;lease:CommercialPdfReadyLease;
  pending?:Pending;attempted:boolean;confirmed:boolean;timer?:ReturnType<typeof setTimeout>};
export interface ReusablePdfBoundary{
  readDraft:OwnerDraftReader;
  publish(policy:Policy,receipt:CommercialPdfCaptureReceipt):void;
  readReady(policy:Policy,receipt:CommercialPdfCaptureReceipt):CommercialStoragePermit;
  preview:typeof previewPermanentPdfDestination;
  provision:ReturnType<typeof createPermanentPdfClient>;
  finish:typeof closePermanentPdfReview;
  dispatch:(request:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>;
}
export class ReusableCommercialPdfOwner implements OwnerPdfDestinationApi{
  readonly #db:DatabaseSync;
  readonly #sessions:OwnerSessions;
  readonly #consent:CommercialPdfConsent;
  readonly #boundary:ReusablePdfBoundary;
  readonly #workerKey:Buffer;
  readonly #destinationKey:Buffer;
  readonly #clock:()=>number;
  #active?:Active;
  #busy=false;
  #closed=false;
  constructor(db:DatabaseSync,sessions:OwnerSessions,consent:CommercialPdfConsent,boundary:ReusablePdfBoundary,
    workerKey:Buffer,destinationKey:Buffer,clock=Date.now){
    if(workerKey.length!==32||destinationKey.length!==32||workerKey.equals(destinationKey))throw deny();
    this.#db=db;this.#sessions=sessions;this.#consent=consent;this.#boundary=boundary;
    this.#workerKey=Buffer.from(workerKey);this.#destinationKey=Buffer.from(destinationKey);this.#clock=clock;
    db.exec(`CREATE TABLE IF NOT EXISTS commercial_pdf_reusable_capture(
      review_id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,draft_digest TEXT NOT NULL,
      reference_commitment TEXT NOT NULL,expires_at INTEGER NOT NULL,
      finished INTEGER NOT NULL DEFAULT 0 CHECK(finished IN (0,1)),
      UNIQUE(draft_id,draft_digest,reference_commitment)) STRICT;`);
  }
  #now(){const n=this.#clock();if(!Number.isSafeInteger(n)||n<0)throw deny();return n;}
  #check(id:string,token:unknown){
    const a=this.#active;
    if(this.#closed||!a||a.policy.binding.reviewId!==id||a.policy.expiresAt<=this.#now()||!this.#sessions.authenticated(token))throw deny();
    return a;
  }
  #clear(a:Active,finished=false){
    if(this.#active!==a)return;
    a.lease.close();if(a.timer)clearTimeout(a.timer);a.pending=undefined;this.#active=undefined;
    if(finished)this.#db.prepare('UPDATE commercial_pdf_reusable_capture SET finished=1 WHERE review_id=?').run(a.policy.binding.reviewId);
  }
  async capture(raw:unknown){
    if(this.#closed||this.#busy||this.#active)throw deny();
    const r=commercialPdfOfferInput.parse(raw);
    if(!r.attachment||r.pdf.mime_type!=='application/pdf'||r.pdf.file_name!==r.attachment.filename)throw deny();
    this.#busy=true;
    let flow:CommercialPdfCapturedFlow|undefined;
    try{
      const draft=await this.#boundary.readDraft(r.draftId);
      const now=this.#now();
      if(this.#closed||draft.id!==r.draftId||draft.digest!==r.draftDigest||
         this.#db.prepare('SELECT 1 FROM commercial_pdf_reusable_capture WHERE finished=0 AND expires_at>? LIMIT 1').get(now))throw deny();
      const policy=parseCommercialPdfCapturePolicy({purpose:'commercial-pdf-capture-v1',expiresAt:now+600000,
        binding:{purpose:'commercial-pdf-storage-v1',reviewId:randomBytes(32).toString('hex'),draftId:r.draftId,
          draftDigest:r.draftDigest,attachment:r.attachment,expiresAt:now+1800000}},now);
      const commitment=commercialReferenceCommitment(r.pdf.download_url);
      let active:Active|undefined;
      flow=new CommercialPdfCapturedFlow(policy,this.#consent,this.#sessions,this.#workerKey,
        (request,live)=>this.#boundary.dispatch(request,()=>live()&&active?.lease.active()===true),
        ()=>{
          this.#db.prepare('INSERT INTO commercial_pdf_reusable_capture(review_id,draft_id,draft_digest,reference_commitment,expires_at) VALUES(?,?,?,?,?)')
            .run(policy.binding.reviewId,r.draftId,r.draftDigest,commitment,policy.expiresAt);
        },this.#clock);
      const receipt=flow.capture(r),lease=new CommercialPdfReadyLease(flow,()=>this.#boundary.readReady(policy,receipt));
      this.#boundary.publish(policy,receipt);
      active={policy,receipt,flow,lease,attempted:false,confirmed:false};
      const current=active;
      current.timer=setTimeout(()=>this.#clear(current),Math.max(1,policy.expiresAt-this.#now()));current.timer.unref();
      this.#active=current;
      return receipt;
    }catch{flow?.close();throw deny();}
    finally{this.#busy=false;}
  }
  async preview(id:string,token:string){
    const a=this.#check(id,token);
    if(this.#busy)throw deny();
    if(a.confirmed){this.#boundary.readReady(a.policy,a.receipt);return null;}
    if(a.attempted)throw deny();
    this.#busy=true;
    try{
      const r=await this.#boundary.preview(id);
      if(this.#check(id,token)!==a||r.snapshot.host!==a.receipt.referenceHost)throw deny();
      const inputs={policy:a.policy,capture:a.receipt,hosts:[r.snapshot.host],snapshot:r.snapshot};
      const view=previewOwnerPdfDestination(this.#sessions,token,inputs,r.address,this.#now());
      if(view.plan.expiresAt!==r.expiresAt)throw deny();
      a.pending={inputs,address:r.address};return view;
    }finally{this.#busy=false;}
  }
  async approve(id:string,token:string,csrf:string,address:string){
    const a=this.#check(id,token);
    if(this.#busy||a.attempted||!a.pending||a.pending.address!==address)throw deny();
    const grant=authorizeOwnerPdfDestination(this.#sessions,token,csrf,a.pending.inputs,address,this.#destinationKey,this.#now());
    a.attempted=true;a.pending=undefined;this.#busy=true;
    try{
      const result=await this.#boundary.provision(id,grant);
      if(this.#check(id,token)!==a||result.reviewId!==id||!result.workerReady||result.attachmentStored||result.approvalCreated||result.sent)throw deny();
      this.#boundary.readReady(a.policy,a.receipt);a.confirmed=true;return result;
    }finally{this.#busy=false;}
  }
  previewStart(id:string,token:unknown){const a=this.#check(id,token);if(!a.confirmed||this.#busy)throw deny();a.lease.bind();return a.flow.previewStart(id,token);}
  async start(id:string,token:unknown,csrf:unknown){const a=this.#check(id,token);a.lease.assertReady();return a.flow.start(id,token,csrf);}
  async review(id:string,token:unknown){const a=this.#check(id,token);a.lease.assertReady();return a.flow.review(id,token);}
  async decide(id:string,token:unknown,csrf:unknown,decision:unknown){
    const a=this.#check(id,token);a.lease.assertReady();const result=await a.flow.decide(id,token,csrf,decision);
    if(result.state==='rejected'){
      // The independent storage rejection is already committed. A lost
      // cleanup response never changes that decision or permits a retry.
      this.#busy=true;
      try{await this.#finish(a);}finally{this.#busy=false;}
    }
    return result;
  }
  async store(id:string,token:unknown){
    const a=this.#check(id,token);if(this.#busy)throw deny();a.lease.assertReady();this.#busy=true;
    try{const receipt=await a.flow.store(id,token);await this.#finish(a);return receipt;}
    catch{this.#clear(a);throw deny();}
    finally{this.#busy=false;}
  }
  async #finish(a:Active){
    a.lease.close();
    let closed=false;
    try{
      const r=await this.#boundary.finish(a.policy.binding.reviewId);
      closed=r.reviewId===a.policy.binding.reviewId&&r.closed===true&&r.approvalCreated===false&&r.sent===false;
    }catch{/* independent expiry reconciliation; never retry the job */}
    this.#clear(a,closed);
  }
  close(){this.#closed=true;if(this.#active)this.#clear(this.#active);this.#workerKey.fill(0);this.#destinationKey.fill(0);}
}
