// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Storage-only owner decision. No download, filesystem publication or SMTP.
// Trusted caller supplies an immutable reference commitment, not an arbitrary
// URL or diagnostic receipt. Production HTTP/socket wiring remains separate.
import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {commercialPdfBindingSchema,type CommercialPdfBinding} from './commercial-pdf-stage.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema=z.strictObject({binding:commercialPdfBindingSchema,referenceCommitment:hex});
const decisionSchema=z.enum(['approve','reject']);
type Input=z.infer<typeof inputSchema>;
type Row={payload:string;session_hash:string;state:string;expires_at:number;decided_at:number|null};
const deny=()=>Error('PDF storage review unavailable; do not retry.');
const hash=(raw:string)=>createHash('sha256').update(raw).digest('hex');
const commitment=(input:Input)=>hash(JSON.stringify(['commercial-pdf-storage-review-v1',input]));
export class CommercialPdfConsent{
  readonly #db:DatabaseSync;
  readonly #sessions:OwnerSessions;
  readonly #read:OwnerDraftReader;
  readonly #now:()=>number;
  constructor(db:DatabaseSync,sessions:OwnerSessions,read:OwnerDraftReader,now=Date.now){
    this.#db=db;this.#sessions=sessions;this.#read=read;this.#now=now;
    // Dedicated owner review database, never the mail ledger. Durable consumed
    // decisions survive worker restarts; no schema change to existing plans.
    db.exec("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS commercial_pdf_storage_reviews(id TEXT PRIMARY KEY,payload TEXT NOT NULL,session_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','authorized','rejected','claimed')),decided_at INTEGER);");
  }
  #require(token:unknown){if(!this.#sessions.authenticated(token))throw deny();return hash(hex.parse(token));}
  #input(raw:unknown){
    const input=inputSchema.parse(raw),now=this.#now();
    if(!Number.isSafeInteger(now)||now<0||input.binding.expiresAt<=now||input.binding.expiresAt-now>3600000)throw deny();
    return input;
  }
  async #draft(b:CommercialPdfBinding,token:unknown){
    this.#require(token);
    const draft=await this.#read(b.draftId);
    this.#require(token);
    if(draft.id!==b.draftId||draft.digest!==b.draftDigest)throw deny();
    return draft;
  }
  #pending(id:string,token:unknown){
    const owner=this.#require(token),row=this.#db.prepare("SELECT * FROM commercial_pdf_storage_reviews WHERE id=? AND session_hash=? AND state='pending' AND expires_at>?").get(hex.parse(id),owner,this.#now()) as Row|undefined;
    if(!row)throw deny();
    const input=this.#input(JSON.parse(row.payload));
    if(input.binding.reviewId!==id||input.binding.expiresAt!==row.expires_at||JSON.stringify(input)!==row.payload)throw deny();
    return input;
  }
  async begin(raw:unknown,token:unknown){
    const owner=this.#require(token),input=this.#input(raw);
    const draft=await this.#draft(input.binding,token);
    this.#input(input);
    this.#db.prepare("INSERT INTO commercial_pdf_storage_reviews(id,payload,session_hash,expires_at,state) VALUES(?,?,?,?,'pending')").run(input.binding.reviewId,JSON.stringify(input),owner,input.binding.expiresAt);
    return {binding:input.binding,brand:draft.brand,to:draft.to,subject:draft.subject,body:draft.body};
  }
  async review(id:string,token:unknown){
    const input=this.#pending(id,token),draft=await this.#draft(input.binding,token);
    const current=this.#pending(id,token);
    if(commitment(input)!==commitment(current))throw deny();
    return {binding:current.binding,brand:draft.brand,to:draft.to,subject:draft.subject,body:draft.body,
      ...this.#sessions.issuePdfStorageReview(token,{reviewId:id,commitment:commitment(current)},current.binding.expiresAt)};
  }
  async decide(id:string,token:unknown,csrf:unknown,raw:unknown){
    const decision=decisionSchema.parse(raw),input=this.#pending(id,token);
    await this.#draft(input.binding,token);
    const current=this.#pending(id,token);
    if(commitment(current)!==commitment(input)||!this.#sessions.consume(token,csrf,{purpose:'pdf-storage-decide',decision,reviewId:id,commitment:commitment(current)}))throw deny();
    const now=this.#now(),state=decision==='approve'?'authorized':'rejected';
    const result=this.#db.prepare("UPDATE commercial_pdf_storage_reviews SET state=?,decided_at=? WHERE id=? AND payload=? AND session_hash=? AND state='pending' AND expires_at>?").run(state,now,id,JSON.stringify(current),this.#require(token),now);
    if(result.changes!==1)throw deny();
    return {reviewId:id,state,attachmentStored:false as const,approvalCreated:false as const,sent:false as const};
  }
  // Internal trusted dispatch only: after a second exact draft read, burn
  // the grant before any network access. No retry after an uncertain dispatch.
  async claim(raw:unknown,token:unknown){
    const input=this.#input(raw),owner=this.#require(token);
    const lease=this.#sessions.capturePdfLabSession(token);
    await this.#draft(input.binding,token);
    const current=this.#input(input),now=this.#now();
    if(!lease.active())throw deny();
    const result=this.#db.prepare("UPDATE commercial_pdf_storage_reviews SET state='claimed' WHERE id=? AND payload=? AND session_hash=? AND state='authorized' AND decided_at<=? AND expires_at>?").run(current.binding.reviewId,JSON.stringify(current),owner,now,now);
    if(result.changes!==1)throw deny();
    return {binding:current.binding,referenceCommitment:current.referenceCommitment,deadline:Math.min(lease.deadline,current.binding.expiresAt),active:lease.active};
  }
}
