// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Permanent private provisioning journal. No runtime wiring, network, OS jobs,
// file references, approval or SMTP. The trusted provisioner owns the database
// and must independently authenticate consent, verify isolation and reconcile
// the actual stage before calling these state transitions.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import * as z from 'zod/v4';
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
const deny=()=>Error('Commercial PDF provisioning unavailable; reconcile before retry.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const ref=z.strictObject({reviewId:hex,permitDigest:hex});
const outcome=z.enum(['stored','not-stored','uncertain']);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Row={review_id:string;permit_digest:string;binding_digest:string;expires_at:number;updated_at:number;state:'claimed'|'ready'|'uncertain'|'closed';outcome:z.infer<typeof outcome>|null};
export class CommercialPdfProvisionJournal {
  readonly #db:DatabaseSync;
  readonly #clock:()=>number;
  // Only an independently secured, dedicated database may be supplied by
  // production. Never point this at the commercial outbox or a caller path.
  constructor(db:DatabaseSync,clock=Date.now){
    this.#db=db;this.#clock=clock;
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS pdf_provision_journal(
        review_id TEXT PRIMARY KEY, permit_digest TEXT NOT NULL,
        binding_digest TEXT NOT NULL, expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('claimed','ready','uncertain','closed')),
        outcome TEXT CHECK(outcome IN ('stored','not-stored','uncertain')),
        CHECK((state='closed' AND outcome IS NOT NULL) OR (state<>'closed' AND outcome IS NULL))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS pdf_provision_single_active
        ON pdf_provision_journal((1)) WHERE state<>'closed';`);
  }
  #now(){const n=this.#clock();if(!Number.isSafeInteger(n)||n<0)throw deny();return n;}
  claim(raw:unknown){
    const now=this.#now(),p=parseCommercialStoragePermit(raw,now);
    const reviewId=p.binding.reviewId,permitDigest=hash(p);
    // Atomic unique claim, including after process restart. Never prune the
    // consumed review ID as part of attachment TTL cleanup.
    try{
      this.#db.prepare("INSERT INTO pdf_provision_journal VALUES(?,?,?,?,?,'claimed',NULL)")
        .run(reviewId,permitDigest,hash(p.binding),p.expiresAt,now);
    }catch{throw deny();}
    return {reviewId,permitDigest};
  }
  // Trusted adapter calls only after actual leaf BPF/worker verification.
  markReady(raw:unknown){
    const now=this.#now(),r=ref.parse(raw);
    const changed=this.#db.prepare("UPDATE pdf_provision_journal SET state='ready',updated_at=? WHERE review_id=? AND permit_digest=? AND state='claimed' AND expires_at>? AND updated_at<=?")
      .run(now,r.reviewId,r.permitDigest,now,now);
    if(changed.changes!==1)throw deny();
    return this.receipt(r.reviewId);
  }
  // Does not release the singleton or make the review eligible for retry.
  markUncertain(raw:unknown){
    const now=this.#now(),r=ref.parse(raw);
    const changed=this.#db.prepare("UPDATE pdf_provision_journal SET state='uncertain',updated_at=? WHERE review_id=? AND permit_digest=? AND state IN ('claimed','ready','uncertain') AND updated_at<=?")
      .run(now,r.reviewId,r.permitDigest,now);
    if(changed.changes!==1)throw deny();
    return this.receipt(r.reviewId);
  }
  // Only after verified quiescence, credential removal and independent
  // stage reconciliation. An unknown outcome must stay 'uncertain'; never
  // infer not-stored from a timeout. No approval or dispatch follows here.
  closeAfterReconciliation(raw:unknown,result:unknown){
    const now=this.#now(),r=ref.parse(raw),final=outcome.parse(result);
    const row=this.receipt(r.reviewId);
    if(row.permitDigest!==r.permitDigest)throw deny();
    if(row.state==='closed'){
      if(row.outcome!==final)throw deny();
      return row;
    }
    const changed=this.#db.prepare("UPDATE pdf_provision_journal SET state='closed',outcome=?,updated_at=? WHERE review_id=? AND permit_digest=? AND state<>'closed' AND updated_at<=?")
      .run(final,now,r.reviewId,r.permitDigest,now);
    if(changed.changes!==1)throw deny();
    return this.receipt(r.reviewId);
  }
  receipt(raw:unknown){
    const id=hex.parse(raw);
    const row=this.#db.prepare('SELECT * FROM pdf_provision_journal WHERE review_id=?').get(id) as Row|undefined;
    if(!row)throw deny();
    return {reviewId:row.review_id,permitDigest:row.permit_digest,bindingDigest:row.binding_digest,
      expiresAt:row.expires_at,updatedAt:row.updated_at,state:row.state,outcome:row.outcome,
      approvalCreated:false as const,sent:false as const};
  }
  active(){
    const row=this.#db.prepare("SELECT review_id FROM pdf_provision_journal WHERE state<>'closed'").get() as {review_id:string}|undefined;
    return row?this.receipt(row.review_id):null;
  }
}
