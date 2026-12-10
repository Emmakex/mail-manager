// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private provisioner entrypoint, not an HTTP/MCP endpoint. The adapter must
// run under the existing root-only OS lock, supply independently sourced
// inputs and a freshly checked prepared draft. No URL, command or path input.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import * as z from 'zod/v4';
import {verifyOwnerPdfDestination} from './commercial-pdf-owner-destination.ts';
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import {CommercialPdfProvisionJournal} from './commercial-pdf-provision-journal.ts';
import {PermanentCommercialPdfLifecycle} from './commercial-pdf-permanent-lifecycle.ts';
import {renderCommercialPdfWorkerJob} from './commercial-pdf-worker-job.ts';
const deny=()=>Error('Commercial PDF private provisioning unavailable; reconcile before retry.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const ref=z.strictObject({reviewId:hex});
const hash=(raw:string)=>createHash('sha256').update(raw).digest('hex');
type Inputs=Parameters<typeof verifyOwnerPdfDestination>[1];
type Row={review_id:string;permit:string|null;permit_digest:string;owner_uid:number;storage_uid:number;expires_at:number};
export interface PrivatePdfProvisionBoundary{
  // Cross-process root lock; callback must be awaited before release.
  exclusive<T>(operation:()=>Promise<T>):Promise<T>;
  // Load root-held policy, exact capture, allowlist and fresh DNS snapshot.
  // Never obtain them from the signed envelope or the browser request.
  loadInputs(reviewId:string):Promise<Inputs>;
  // Independently check the authoritative draft is prepared, unblocked and
  // has exactly this digest. A later storage read must repeat this check.
  assertPreparedDraft(id:string,digest:string):Promise<void>;
}
export class PrivatePdfProvisioner{
  readonly #db:DatabaseSync;
  readonly #journal:CommercialPdfProvisionJournal;
  readonly #lifecycle:PermanentCommercialPdfLifecycle;
  readonly #boundary:PrivatePdfProvisionBoundary;
  readonly #key:Buffer;
  readonly #ownerUid:number;
  readonly #storageUid:number;
  readonly #clock:()=>number;
  constructor(db:DatabaseSync,journal:CommercialPdfProvisionJournal,lifecycle:PermanentCommercialPdfLifecycle,
    boundary:PrivatePdfProvisionBoundary,key:Buffer,ownerUid:number,storageUid:number,clock=Date.now){
    if(!Buffer.isBuffer(key)||key.length!==32||
      ![ownerUid,storageUid].every(v=>Number.isSafeInteger(v)&&v>0&&v<4294967295)||ownerUid===storageUid)throw deny();
    this.#db=db;this.#journal=journal;this.#lifecycle=lifecycle;this.#boundary=boundary;
    this.#key=Buffer.from(key);this.#ownerUid=ownerUid;this.#storageUid=storageUid;this.#clock=clock;
    // Dedicated trusted private DB, not owner browser DB or mail ledger.
    // Keep consumed review tombstones; clear permit metadata after recovery.
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS pdf_destination_consumed(
      review_id TEXT PRIMARY KEY,permit TEXT,permit_digest TEXT NOT NULL,
      owner_uid INTEGER NOT NULL,storage_uid INTEGER NOT NULL,expires_at INTEGER NOT NULL
      ) STRICT;`);
  }
  async provision(rawRef:unknown,envelope:unknown){
    const {reviewId}=ref.parse(rawRef);
    return this.#boundary.exclusive(async()=>{
      if(this.#journal.active()||this.#db.prepare('SELECT 1 FROM pdf_destination_consumed WHERE review_id=?').get(reviewId))throw deny();
      const inputs=await this.#boundary.loadInputs(reviewId);
      const p=verifyOwnerPdfDestination(envelope,inputs,this.#key,this.#clock());
      if(p.binding.reviewId!==reviewId)throw deny();
      await this.#boundary.assertPreparedDraft(p.binding.draftId,p.binding.draftDigest);
      const current=verifyOwnerPdfDestination(envelope,inputs,this.#key,this.#clock());
      const serialized=JSON.stringify(current);
      if(JSON.stringify(p)!==serialized)throw deny();
      renderCommercialPdfWorkerJob(current,this.#ownerUid,this.#storageUid,this.#clock());
      // Durable one-use reservation BEFORE activation; even an ambiguous
      // failure before lifecycle.claim cannot permit replay of this review.
      this.#db.prepare('INSERT INTO pdf_destination_consumed VALUES(?,?,?,?,?,?)')
        .run(reviewId,serialized,hash(serialized),this.#ownerUid,this.#storageUid,current.expiresAt);
      const ready=await this.#lifecycle.activate(current,this.#ownerUid,this.#storageUid);
      if(ready.reviewId!==reviewId)throw deny();
      return {reviewId,expiresAt:ready.expiresAt,workerReady:true as const,
        attachmentStored:false as const,approvalCreated:false as const,sent:false as const};
    });
  }
  // Recover from the original durable permit, never from browser data.
  // No active journal: no OS cleanup is attempted without proof of ownership.
  // Pre-claim failures retain a consumed tombstone; a trusted maintenance
  // process must reconcile orphan metadata, not retry the operation.
  async recover(){
    return this.#boundary.exclusive(async()=>{
      const active=this.#journal.active();
      if(!active)return null;
      const r=this.#db.prepare('SELECT * FROM pdf_destination_consumed WHERE review_id=?').get(active.reviewId) as Row|undefined;
      if(!r||!r.permit||hash(r.permit)!==r.permit_digest||r.permit_digest!==active.permitDigest||
        r.expires_at!==active.expiresAt||r.owner_uid!==this.#ownerUid||r.storage_uid!==this.#storageUid)throw deny();
      const p=parseCommercialStoragePermit(JSON.parse(r.permit),r.expires_at-1);
      if(JSON.stringify(p)!==r.permit||p.binding.reviewId!==active.reviewId)throw deny();
      const receipt=await this.#lifecycle.recover(p,r.owner_uid,r.storage_uid);
      const result=this.#db.prepare('UPDATE pdf_destination_consumed SET permit=NULL WHERE review_id=? AND permit_digest=?').run(r.review_id,r.permit_digest);
      if(result.changes!==1)throw deny();
      return receipt;
    });
  }
  close(){this.#key.fill(0);}
}
