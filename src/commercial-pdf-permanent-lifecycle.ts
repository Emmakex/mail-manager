// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private lifecycle integration. No HTTP, DNS, shell or SMTP entrypoint.
// The concrete trusted adapter must hold the shared OS lock across each call,
// independently authenticate the owner decision and reconcile actual resources.
import {createHash} from 'node:crypto';
import {CommercialJobLifecycle,type CommercialJobPlatform,type WorkerJob} from './commercial-pdf-job-lifecycle.ts';
import {CommercialPdfProvisionJournal} from './commercial-pdf-provision-journal.ts';
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import {renderCommercialPdfWorkerJob} from './commercial-pdf-worker-job.ts';
const deny=()=>Error('Commercial PDF provisioning unavailable; reconcile before retry.');
type Claim={reviewId:string;permitDigest:string};
type Result='stored'|'not-stored'|'uncertain';
export interface PermanentCommercialPdfPlatform extends CommercialJobPlatform{
  // Must independently verify that no worker/socket/readiness/credentials or
  // expiry job remain for this exact review. On restart, perform only exact,
  // idempotent cleanup, never activate. Determine outcome from verified
  // stage/receipt evidence, not from absence after expiry or an RPC timeout.
  reconcileClosedJob(job:WorkerJob):Promise<Result>;
}
export class PermanentCommercialPdfLifecycle{
  readonly #journal:CommercialPdfProvisionJournal;
  readonly #platform:PermanentCommercialPdfPlatform;
  readonly #clock:()=>number;
  #flow?:CommercialJobLifecycle;
  #claim?:Claim;
  #busy=false;
  constructor(journal:CommercialPdfProvisionJournal,platform:PermanentCommercialPdfPlatform,clock=Date.now){
    this.#journal=journal;this.#platform=platform;this.#clock=clock;
  }
  async activate(raw:unknown,ownerUid:number,storageUid:number){
    if(this.#busy||this.#flow||this.#journal.active())throw deny();
    const permit=parseCommercialStoragePermit(raw,this.#clock());
    const p=this.#platform,j=this.#journal;
    this.#busy=true;
    try{
      // The durable claim occurs after OS idle validation but before any
      // mutable platform operation. A failed claim never triggers cleanup.
      const adapter:CommercialJobPlatform={
        assertIdle:job=>p.assertIdle(job),
        claim:async job=>{this.#claim=j.claim(permit);await p.claim(job);},
        armExpiry:job=>p.armExpiry(job),stage:job=>p.stage(job),
        startSocket:job=>p.startSocket(job),
        verifySocketAndIsolation:job=>p.verifySocketAndIsolation(job),
        publishReady:async(job,ready)=>{
          await p.publishReady(job,ready);
          if(!this.#claim)throw deny();
          j.markReady(this.#claim);
        },
        stopSocket:job=>p.stopSocket(job),retractReady:job=>p.retractReady(job),
        stopInstances:job=>p.stopInstances(job),assertQuiescent:job=>p.assertQuiescent(job),
        removeCredentialsAndUnit:job=>p.removeCredentialsAndUnit(job),
        disarmExpiry:job=>p.disarmExpiry(job)
      };
      this.#flow=new CommercialJobLifecycle(adapter,this.#clock);
      return await this.#flow.activate(permit,ownerUid,storageUid);
    }catch{
      if(this.#claim)try{j.markUncertain(this.#claim);}catch{/* retain durable claim */}
      throw deny();
    }finally{this.#busy=false;}
  }
  // Closing a live instance does not release the durable singleton until
  // independent reconciliation has succeeded. A crash is handled by recover.
  async close(){
    if(this.#busy||!this.#flow||!this.#claim)throw deny();
    this.#busy=true;
    try{await this.#flow.close();this.#journal.markUncertain(this.#claim);}
    catch{try{this.#journal.markUncertain(this.#claim);}catch{}throw deny();}
    finally{this.#busy=false;}
  }
  // Trusted recovery input is the original independently persisted exact
  // permit, not a request from MCP or browser. Historical validation is
  // cleanup-only and never grants renewed network access.
  async recover(raw:unknown,ownerUid:number,storageUid:number){
    if(this.#busy)throw deny();
    const active=this.#journal.active();
    if(!active)throw deny();
    const historical=active.expiresAt-1;
    const permit=parseCommercialStoragePermit(raw,historical);
    const digest=createHash('sha256').update(JSON.stringify(permit)).digest('hex');
    const bindingDigest=createHash('sha256').update(JSON.stringify(permit.binding)).digest('hex');
    if(permit.binding.reviewId!==active.reviewId||digest!==active.permitDigest||
      bindingDigest!==active.bindingDigest||permit.expiresAt!==active.expiresAt)throw deny();
    const job=renderCommercialPdfWorkerJob(permit,ownerUid,storageUid,historical);
    const claim={reviewId:active.reviewId,permitDigest:active.permitDigest};
    this.#busy=true;
    try{
      this.#journal.markUncertain(claim);
      const result=await this.#platform.reconcileClosedJob(job);
      const receipt=this.#journal.closeAfterReconciliation(claim,result);
      this.#flow=undefined;this.#claim=undefined;
      return receipt;
    }catch{throw deny();}
    finally{this.#busy=false;}
  }
}
