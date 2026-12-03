// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Isolated durable owner-grant reservation. No filesystem staging or send.
import {DatabaseSync} from 'node:sqlite';
import type {KeyObject} from 'node:crypto';
import * as z from 'zod/v4';
import {validateDraft,suppressionKey} from './outbox.ts';
import {verifyOwnerGrant,ownerGrantSchema} from './owner-review-grant.ts';
import type {ReviewedApproval} from './reviewed-send.ts';

export class OwnerReviewLedger {
  private db:DatabaseSync;
  // Both databases must be at trusted configured paths; the ledger belongs
  // exclusively to the future broker. Never accept paths from an HTTP request.
  constructor(path:string){
    this.db=new DatabaseSync(path);
    try{
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS owner_review_reservations(nonce TEXT PRIMARY KEY, draft_id TEXT NOT NULL UNIQUE, draft_digest TEXT NOT NULL, owner_subject TEXT NOT NULL, attachment_sha256 TEXT, attachment_size INTEGER, reviewed_at INTEGER NOT NULL, reserved_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state='reserved'), CHECK((attachment_sha256 IS NULL AND attachment_size IS NULL) OR (attachment_sha256 IS NOT NULL AND attachment_size IS NOT NULL AND attachment_size BETWEEN 5 AND 5242880)));");
    }catch(error){this.db.close();throw error;}
  }
  close(){this.db.close();}

  // outbox is a read-only connection to the real, trusted Mail Manager database
  // in deployment. No caller-supplied draft payload is accepted.
  reserve(raw:unknown,signature:unknown,pdf:Buffer,opts:{
    outbox:DatabaseSync;publicKey:KeyObject;expectedOwner:string;now:number;
  }):{nonce:string;approval:ReviewedApproval}{
    const g=ownerGrantSchema.parse(raw);
    const id=z.uuid().parse(g.draftId);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const row=opts.outbox.prepare('SELECT * FROM drafts WHERE id=?').get(id);
      if(!row||row.status!=='prepared')throw Error('Draft unavailable or not prepared');
      const draft=validateDraft(row as Parameters<typeof validateDraft>[0]);
      const verified=verifyOwnerGrant(g,signature,{
        publicKey:opts.publicKey,expectedOwner:opts.expectedOwner,draft,pdf,now:opts.now
      });
      if(opts.outbox.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(draft.to)))
        throw Error('Recipient blocked');
      const result=this.db.prepare("INSERT INTO owner_review_reservations(nonce,draft_id,draft_digest,owner_subject,attachment_sha256,attachment_size,reviewed_at,reserved_at,expires_at,state) VALUES(?,?,?,?,?,?,?,?,?,'reserved') ON CONFLICT DO NOTHING").run(
        verified.nonce,draft.id,draft.digest,g.ownerSubject,g.attachment?.sha256??null,
        g.attachment?.size??null,g.reviewedAt,opts.now,verified.approval.expiresAt);
      if(result.changes!==1)throw Error('Owner approval already reserved; manual reconciliation required');
      this.db.exec('COMMIT');
      return verified;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  status(id:string){
    return this.db.prepare('SELECT draft_id,draft_digest,attachment_sha256,attachment_size,reserved_at,expires_at,state FROM owner_review_reservations WHERE draft_id=?').get(z.uuid().parse(id))??null;
  }
}
// A reservation is NOT a staged manifest and cannot authorize transport.
// The separate outbox database cannot be locked atomically with this ledger.
// The future broker must re-read the real draft and suppression immediately
// before publication; final Mail Manager claim checks remain mandatory.
// Never delete a reservation on failure; reconcile explicitly.
