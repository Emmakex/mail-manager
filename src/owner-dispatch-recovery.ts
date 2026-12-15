// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Root-selected, one-time recovery of a previously published attachment or direct text reply approval.
// No expiry extension, new approval publication, or automatic transport.
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {reviewedSchema} from './reviewed-send.ts';
import {commercialPdfBindingSchema} from './commercial-pdf-stage.ts';
import {attachmentBindingDigest} from './owner-attachment-approval.ts';
import {dispatchCommitment} from './owner-reviewed-dispatch.ts';
import {readConsumedDecision} from './owner-approval-publisher.ts';
const deny=()=>Error('Recovery unavailable; reconcile before another decision.');
const permitSchema=z.strictObject({purpose:z.enum(['owner-dispatch-recovery-v1','owner-text-reply-recovery-v1']),recoveryId:z.string().regex(/^[a-f0-9]{64}$/),manifest:reviewedSchema,expiresAt:z.number().int().positive()});
type Permit=z.infer<typeof permitSchema>;
export class OwnerDispatchRecovery{
  readonly #db:DatabaseSync;
  readonly #permit:Permit;
  readonly #clock:()=>number;
  constructor(db:DatabaseSync,raw:unknown,clock=Date.now){
    this.#db=db;this.#permit=permitSchema.parse(raw);this.#clock=clock;
    if((this.#permit.purpose==='owner-dispatch-recovery-v1')!==!!this.#permit.manifest.attachment||this.#permit.expiresAt>this.#permit.manifest.expiresAt)throw deny();
    db.exec("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS owner_dispatch_recovery_consumed(draft_id TEXT PRIMARY KEY,recovery_id TEXT NOT NULL UNIQUE,manifest_commitment TEXT NOT NULL,consumed_at INTEGER NOT NULL) STRICT;");
  }
  matches(id:string){return id===this.#permit.manifest.id;}
  available(id:string){
    const p=this.#permit,m=p.manifest,now=this.#clock();
    if(id!==m.id||!Number.isSafeInteger(now)||p.expiresAt<=now||p.expiresAt-now>3600000||
      this.#db.prepare('SELECT 1 FROM owner_dispatch_recovery_consumed WHERE draft_id=? OR recovery_id=?').get(id,p.recoveryId))throw deny();
    if(p.purpose==='owner-text-reply-recovery-v1'){
      // Reconcile the original text-only decision without republishing it.
      // No new expiry, no synthetic approval, no attachment conversion.
      const rows=this.#db.prepare("SELECT plan_id FROM owner_review_approvals WHERE draft_id=?").all(id);
      if(rows.length!==1||typeof rows[0].plan_id!=='string')throw deny();
      const decision=readConsumedDecision(this.#db,{planId:rows[0].plan_id,draftId:id,digest:m.digest},now);
      if(decision.expiresAt!==m.expiresAt||m.attachment!==undefined)throw deny();
      if(this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_attachment_approvals'").get()&&
         this.#db.prepare("SELECT 1 FROM owner_attachment_approvals WHERE draft_id=?").get(id))throw deny();
      return {recoveryId:p.recoveryId,manifest:m,expiresAt:p.expiresAt,replyOnly:true};
    }
    const row=this.#db.prepare("SELECT binding,binding_digest,digest,decided_at,expires_at FROM owner_attachment_approvals WHERE draft_id=? AND state='consumed'").get(id);
    if(!row||typeof row.binding!=='string'||row.digest!==m.digest||typeof row.decided_at!=='number'||typeof row.expires_at!=='number'||
      row.decided_at>now||row.decided_at>=row.expires_at)throw deny();
    const b=commercialPdfBindingSchema.parse(JSON.parse(row.binding));
    if(JSON.stringify(b)!==row.binding||attachmentBindingDigest(b)!==row.binding_digest||b.draftId!==id||b.draftDigest!==m.digest||
      m.expiresAt!==Math.min(b.expiresAt,row.decided_at+3600000)||JSON.stringify(m.attachment)!==JSON.stringify(b.attachment))throw deny();
    return {recoveryId:p.recoveryId,manifest:m,expiresAt:p.expiresAt,replyOnly:false};
  }
  consume(id:string,recoveryId:string,commitment:string){
    const p=this.available(id);
    if(p.recoveryId!==recoveryId||dispatchCommitment(p.manifest)!==commitment)throw deny();
    if(this.#db.prepare('INSERT INTO owner_dispatch_recovery_consumed VALUES(?,?,?,?) ON CONFLICT DO NOTHING').run(id,recoveryId,commitment,this.#clock()).changes!==1)throw deny();
  }
}
