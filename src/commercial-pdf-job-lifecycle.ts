// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Trusted private lifecycle coordinator; no systemd or public API here.
// Root-only adapter must serialize operations under the shared lock.
import {renderCommercialPdfWorkerJob} from './commercial-pdf-worker-job.ts';
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
const deny=()=>Error('Commercial PDF job unavailable; reconcile before retry.');
export type WorkerJob=ReturnType<typeof renderCommercialPdfWorkerJob>;
export interface CommercialJobPlatform{
  assertIdle(job:WorkerJob):Promise<void>;
  // Durable exclusive claim; a restart must not reuse a review.
  claim(job:WorkerJob):Promise<void>;
  // Independent expiry rollback before staging credentials or units.
  armExpiry(job:WorkerJob):Promise<void>;
  stage(job:WorkerJob):Promise<void>;
  startSocket(job:WorkerJob):Promise<void>;
  verifySocketAndIsolation(job:WorkerJob):Promise<void>;
  // Root-owned atomic readiness publication, last.
  publishReady(job:WorkerJob,readyJson:string):Promise<void>;
  // Idempotent exact-review cleanup; never touch stages.
  stopSocket(job:WorkerJob):Promise<void>;
  retractReady(job:WorkerJob):Promise<void>;
  stopInstances(job:WorkerJob):Promise<void>;
  assertQuiescent(job:WorkerJob):Promise<void>;
  removeCredentialsAndUnit(job:WorkerJob):Promise<void>;
  disarmExpiry(job:WorkerJob):Promise<void>;
}
export class CommercialJobLifecycle{
  readonly #platform:CommercialJobPlatform;
  readonly #clock:()=>number;
  #state:'idle'|'claiming'|'starting'|'ready'|'closing'|'closed'|'uncertain'='idle';
  #job?:WorkerJob;
  constructor(platform:CommercialJobPlatform,clock=Date.now){this.#platform=platform;this.#clock=clock;}
  get state(){return this.#state;}
  #check(job:WorkerJob){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now>=job.expiresAt)throw deny();
  }
  async activate(raw:unknown,ownerUid:number,storageUid:number){
    if(this.#state!=='idle')throw deny();
    const permit=parseCommercialStoragePermit(raw,this.#clock());
    const job=renderCommercialPdfWorkerJob(permit,ownerUid,storageUid,this.#clock());
    const ready=JSON.stringify({purpose:'commercial-pdf-worker-ready-v1',permit,ownerUid,storageUid})+'\n';
    this.#state='claiming';this.#job=job;
    try{
      this.#check(job);await this.#platform.assertIdle(job);this.#check(job);
      // A claim error has uncertain ownership. Never clean another job.
      await this.#platform.claim(job);
    }catch{this.#state='uncertain';throw deny();}
    this.#state='starting';
    try{
      this.#check(job);await this.#platform.armExpiry(job);this.#check(job);
      await this.#platform.stage(job);this.#check(job);
      await this.#platform.startSocket(job);this.#check(job);
      await this.#platform.verifySocketAndIsolation(job);this.#check(job);
      await this.#platform.publishReady(job,ready);this.#check(job);
      this.#state='ready';return {reviewId:job.reviewId,expiresAt:job.expiresAt};
    }catch{
      try{await this.#cleanup(job);}catch{/* state remains uncertain */}
      throw deny();
    }
  }
  async #cleanup(job:WorkerJob){
    this.#state='closing';
    try{
      // Continue independent shutdown steps if one fails. Do not remove
      // credentials or disarm expiry when shutdown cannot be verified.
      let failed=false;
      for(const stop of [()=>this.#platform.stopSocket(job),()=>this.#platform.retractReady(job),()=>this.#platform.stopInstances(job)]){
        try{await stop();}catch{failed=true;}
      }
      try{await this.#platform.assertQuiescent(job);}catch{failed=true;}
      if(failed)throw deny();
      await this.#platform.removeCredentialsAndUnit(job);
      await this.#platform.disarmExpiry(job);
      this.#state='closed';
    }catch{this.#state='uncertain';throw deny();}
  }
  async close(){
    if(this.#state!=='ready'||!this.#job)throw deny();
    await this.#cleanup(this.#job);
  }
}
