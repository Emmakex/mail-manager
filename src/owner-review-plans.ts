// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Phase 10 core only. No HTTP, SMTP, root-file writes or public MCP registration.
// The caller must supply an independently authenticated owner session and
// trusted databases. Never use an OAuth access token or CRM cell as a session.
import {createHash,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {validateDraft,suppressionKey,type Draft} from './outbox.ts';
import {htmlBody,reviewedSchema,type ReviewedApproval} from './reviewed-send.ts';

const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const reviewDecisionSchema=z.strictObject({planId:hex,draftId:z.uuid(),digest:hex,decision:z.enum(['approve','reject'])});
const PLAN_TTL=10*60*1000;
const APPROVAL_TTL=60*60*1000;
type PlanRow={id:string;draft_id:string;digest:string;session_hash:string;expires_at:number;state:'pending'|'consumed'|'rejected'|'expired'};
const sessionHash=(session:string)=>createHash('sha256').update(hex.parse(session)).digest('hex');
const invalid=()=>Error('Review unavailable, expired or changed');

export function readReviewableDraft(db:DatabaseSync,id:string):Draft{
  z.uuid().parse(id);
  const row=db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  if(!row||row.status!=='prepared'||row.message_id!==null)throw invalid();
  const draft=validateDraft(row as Parameters<typeof validateDraft>[0]);
  if(db.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(draft.to)))throw invalid();
  return draft;
}

export class OwnerReviewPlans{
  private readonly plans:DatabaseSync;
  private readonly ledger:DatabaseSync;
  constructor(plans:DatabaseSync,ledger:DatabaseSync){
    if(plans===ledger)throw Error('Separate review store required');
    this.plans=plans;this.ledger=ledger;
    // The operator must provision the review store separately from the ledger.
    plans.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS owner_review_plans(id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,digest TEXT NOT NULL,session_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','consumed','rejected','expired'))); CREATE UNIQUE INDEX IF NOT EXISTS owner_review_single_active ON owner_review_plans(draft_id) WHERE state IN ('pending','consumed'); CREATE TABLE IF NOT EXISTS owner_review_approvals(plan_id TEXT PRIMARY KEY,draft_id TEXT NOT NULL,digest TEXT NOT NULL,decided_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);");
  }
  begin(draftId:string,ownerSession:string,now=Date.now()){
    const owner=sessionHash(ownerSession),draft=readReviewableDraft(this.ledger,draftId);
    const planId=randomBytes(32).toString('hex'),expiresAt=now+PLAN_TTL;
    this.plans.exec('BEGIN IMMEDIATE');
    try{
      this.plans.prepare("UPDATE owner_review_plans SET state='expired' WHERE draft_id=? AND state='pending' AND expires_at<=?").run(draftId,now);
      this.plans.prepare("INSERT INTO owner_review_plans VALUES(?,?,?,?,?,'pending')").run(planId,draft.id,draft.digest,owner,expiresAt);
      this.plans.exec('COMMIT');
    }catch(error){this.plans.exec('ROLLBACK');throw error;}
    return this.preview(planId,ownerSession,now);
  }
  private pending(planId:string,ownerSession:string,now:number){
    const row=this.plans.prepare("SELECT * FROM owner_review_plans WHERE id=? AND session_hash=? AND state='pending' AND expires_at>?").get(hex.parse(planId),sessionHash(ownerSession),now) as PlanRow|undefined;
    if(!row)throw invalid();
    const draft=readReviewableDraft(this.ledger,row.draft_id);
    if(row.digest!==draft.digest)throw invalid();
    return {row,draft};
  }
  preview(planId:string,ownerSession:string,now=Date.now()){
    const {row,draft}=this.pending(planId,ownerSession,now);
    // Browser must render these values as text, never raw HTML from email.
    return {planId:row.id,expiresAt:row.expires_at,draftId:draft.id,digest:draft.digest,
      brand:draft.brand,leadId:draft.leadId,from:draft.from,to:draft.to,subject:draft.subject,
      body:draft.body,basis:draft.basis,evidenceUrl:draft.evidenceUrl,html:htmlBody(draft.body),
      format:'html-v1' as const,attachment:null};
  }
  decide(raw:unknown,ownerSession:string,now=Date.now()):
    {state:'rejected'}|{state:'consumed';manifest:ReviewedApproval}{
    const input=reviewDecisionSchema.parse(raw);
    const {row,draft}=this.pending(input.planId,ownerSession,now);
    if(input.draftId!==draft.id||input.digest!==draft.digest)throw invalid();
    // Produce exactly the existing reviewed-send schema, without writing any
    // approval or invoking transport. Persistent publication is a later broker.
    const manifest=input.decision==='approve'?reviewedSchema.parse({
      id:draft.id,digest:draft.digest,expiresAt:now+APPROVAL_TTL,format:'html-v1'}):undefined;
    const state=manifest?'consumed':'rejected';
    // Single consumption even across concurrent review workers. On uncertain
    // downstream publication, leave consumed; never regenerate automatically.
    this.plans.exec('BEGIN IMMEDIATE');
    try{
      const changed=this.plans.prepare("UPDATE owner_review_plans SET state=? WHERE id=? AND draft_id=? AND digest=? AND session_hash=? AND state='pending' AND expires_at>?").run(state,row.id,draft.id,draft.digest,sessionHash(ownerSession),now);
      if(changed.changes!==1)throw invalid();
      if(manifest)this.plans.prepare("INSERT INTO owner_review_approvals VALUES(?,?,?,?,?)").run(row.id,draft.id,draft.digest,now,manifest.expiresAt);
      this.plans.exec('COMMIT');
    }catch(error){this.plans.exec('ROLLBACK');throw error;}
    return manifest?{state:'consumed',manifest}:{state:'rejected'};
  }
}
