// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Independent email approval for a verified staged PDF, not storage consent.
// Trusted owner-side adapter must obtain the receipt from the actual storage
// flow, never a browser request or MCP-supplied receipt. No SMTP here.
import {createHash,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {commercialPdfBindingSchema,type CommercialPdfBinding} from './commercial-pdf-stage.ts';
import {htmlBody,reviewedSchema} from './reviewed-send.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
import type {OwnerSessions} from './owner-review-session.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const attachmentApprovalRequest=z.strictObject({planId:hex,draftId:z.uuid(),digest:hex,bindingDigest:hex});
const receiptSchema=z.strictObject({reviewId:hex,draftId:z.uuid(),draftDigest:hex,attachment:commercialPdfBindingSchema.shape.attachment,
  expiresAt:z.number().int().positive(),attachmentStored:z.literal(true),approvalCreated:z.literal(false),sent:z.literal(false)});
const deny=()=>Error('Attachment approval unavailable; reconcile before retry.');
const hash=(raw:string)=>createHash('sha256').update(raw).digest('hex');
export const attachmentBindingDigest=(b:CommercialPdfBinding)=>hash(JSON.stringify(['commercial-pdf-mail-approval-v1',commercialPdfBindingSchema.parse(b)]));
type Row={id:string;draft_id:string;digest:string;binding:string;binding_digest:string;session_hash:string;expires_at:number;state:string;decided_at:number|null};
function exact(row:Row){
  const b=commercialPdfBindingSchema.parse(JSON.parse(row.binding));
  if(JSON.stringify(b)!==row.binding||b.draftId!==row.draft_id||b.draftDigest!==row.digest||attachmentBindingDigest(b)!==row.binding_digest)throw deny();
  return b;
}
export class OwnerAttachmentApproval{
  readonly #db:DatabaseSync;
  readonly #sessions:OwnerSessions;
  readonly #read:OwnerDraftReader;
  readonly #clock:()=>number;
  constructor(db:DatabaseSync,sessions:OwnerSessions,read:OwnerDraftReader,clock=Date.now){
    this.#db=db;this.#sessions=sessions;this.#read=read;this.#clock=clock;
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS owner_attachment_approvals(
        id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,digest TEXT NOT NULL,
        binding TEXT NOT NULL,binding_digest TEXT NOT NULL,session_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','consumed','rejected','expired')),
        decided_at INTEGER) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS owner_attachment_one_live ON owner_attachment_approvals(draft_id)
      WHERE state IN ('pending','consumed');`);
  }
  #owner(token:unknown){if(!this.#sessions.authenticated(token))throw deny();return hash(hex.parse(token));}
  #now(){const n=this.#clock();if(!Number.isSafeInteger(n)||n<0)throw deny();return n;}
  async #draft(b:CommercialPdfBinding,token:unknown){
    this.#owner(token);const d=await this.#read(b.draftId);this.#owner(token);
    if(d.thread||d.id!==b.draftId||d.digest!==b.draftDigest||b.expiresAt<=this.#now())throw deny();
    return d;
  }
  #pending(id:string,token:unknown){
    const row=this.#db.prepare("SELECT * FROM owner_attachment_approvals WHERE id=? AND session_hash=? AND state='pending' AND expires_at>?").get(hex.parse(id),this.#owner(token),this.#now()) as Row|undefined;
    if(!row)throw deny();exact(row);return row;
  }
  async begin(raw:unknown,token:unknown){
    const r=receiptSchema.parse(raw),owner=this.#owner(token),now=this.#now();
    const b=commercialPdfBindingSchema.parse({purpose:'commercial-pdf-storage-v1',reviewId:r.reviewId,draftId:r.draftId,draftDigest:r.draftDigest,attachment:r.attachment,expiresAt:r.expiresAt});
    if(b.expiresAt<=now||b.expiresAt-now>3600000)throw deny();
    await this.#draft(b,token);
    const id=randomBytes(32).toString('hex'),expires=Math.min(b.expiresAt,this.#now()+600000);
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      if(this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_review_plans'").get()&&
        this.#db.prepare("SELECT 1 FROM owner_review_plans WHERE draft_id=? AND (state='consumed' OR (state='pending' AND expires_at>?))").get(b.draftId,this.#now()))throw deny();
      this.#db.prepare("UPDATE owner_attachment_approvals SET state='expired' WHERE draft_id=? AND state='pending' AND expires_at<=?").run(b.draftId,this.#now());
      this.#db.prepare("INSERT INTO owner_attachment_approvals VALUES(?,?,?,?,?,?,?,'pending',NULL)").run(id,b.draftId,b.draftDigest,JSON.stringify(b),attachmentBindingDigest(b),owner,expires);
      this.#db.exec('COMMIT');
    }catch(e){this.#db.exec('ROLLBACK');throw e;}
    return {planId:id,expiresAt:expires};
  }
  async preview(id:string,token:unknown){
    const row=this.#pending(id,token),b=exact(row),d=await this.#draft(b,token),fresh=this.#pending(id,token);
    if(fresh.binding!==row.binding||fresh.binding_digest!==row.binding_digest)throw deny();
    const actions=this.#sessions.issuePdfMailReview(token,{planId:id,bindingDigest:row.binding_digest},row.expires_at);
    return {planId:id,expiresAt:row.expires_at,binding:b,bindingDigest:row.binding_digest,from:d.from,to:d.to,brand:d.brand,leadId:d.leadId,
      subject:d.subject,body:d.body,html:htmlBody(d.body),basis:d.basis,evidenceUrl:d.evidenceUrl,
      ...actions};
  }
  async decide(id:string,token:unknown,csrf:unknown,raw:unknown){
    const decision=z.enum(['approve','reject']).parse(raw),row=this.#pending(id,token),b=exact(row);
    await this.#draft(b,token);
    const fresh=this.#pending(id,token);
    if(fresh.binding!==row.binding||fresh.binding_digest!==row.binding_digest||
      !this.#sessions.consume(token,csrf,{purpose:'pdf-mail-decide',planId:id,bindingDigest:row.binding_digest,decision}))throw deny();
    const now=this.#now(),state=decision==='approve'?'consumed':'rejected';
    if(this.#db.prepare("UPDATE owner_attachment_approvals SET state=?,decided_at=? WHERE id=? AND binding_digest=? AND session_hash=? AND state='pending' AND expires_at>?")
      .run(state,now,id,row.binding_digest,this.#owner(token),now).changes!==1)throw deny();
    const manifest=decision==='approve'?reviewedSchema.parse({id:b.draftId,digest:b.draftDigest,expiresAt:Math.min(b.expiresAt,now+3600000),format:'html-v1',attachment:b.attachment}):null;
    return {state,request:attachmentApprovalRequest.parse({planId:id,draftId:b.draftId,digest:b.draftDigest,bindingDigest:row.binding_digest}),manifest,sent:false as const};
  }
}
// Root-side reader of the exact consumed decision. Publication must additionally
// verify the actual stage, current prepared draft and exclusive manifest.
export function readAttachmentApproval(db:DatabaseSync,raw:unknown,now=Date.now()){
  const request=attachmentApprovalRequest.parse(raw);
  const row=db.prepare("SELECT * FROM owner_attachment_approvals WHERE id=?").get(request.planId) as Row|undefined;
  if(!row||row.state!=='consumed'||row.draft_id!==request.draftId||row.digest!==request.digest||row.binding_digest!==request.bindingDigest||
    !Number.isSafeInteger(now)||now<0||row.decided_at===null||!Number.isSafeInteger(row.decided_at)||row.decided_at>now||
    row.decided_at>=row.expires_at||now-row.decided_at>=60000)throw deny();
  const binding=exact(row);
  if(binding.expiresAt<=now||binding.expiresAt-now>3600000||row.expires_at>binding.expiresAt)throw deny();
  return {request,binding,expiresAt:Math.min(binding.expiresAt,row.decided_at+3600000)};
}
