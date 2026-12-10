// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Narrow approval broker core: a signed exact review can stage an approval, never send.
import type {DatabaseSync} from 'node:sqlite';
import type {KeyObject} from 'node:crypto';
import {validateDraft,suppressionKey} from './outbox.ts';
import {ownerGrantSchema,verifyOwnerGrant} from './owner-review-grant.ts';
import type {OwnerReviewLedger} from './owner-review-ledger.ts';
import type {ReviewedApproval} from './reviewed-send.ts';

export function stageOwnerGrant(raw:unknown,signature:unknown,pdf:Buffer,config:{
  outbox:DatabaseSync;ledger:OwnerReviewLedger;publicKey:KeyObject;expectedOwner:string;
  publish:(approval:ReviewedApproval,pdf:Buffer)=>void;clock?:()=>number;
}){
  const g=ownerGrantSchema.parse(raw);
  const bytes=Buffer.from(pdf);
  const now=config.clock??Date.now;
  const options={outbox:config.outbox,publicKey:config.publicKey,expectedOwner:config.expectedOwner,now:now()};
  const reserved=config.ledger.reserve(g,signature,bytes,options);
  // A committed reservation survives any later failure. Never retry implicitly.
  const row=config.outbox.prepare('SELECT * FROM drafts WHERE id=?').get(g.draftId);
  if(!row||row.status!=='prepared')throw Error('Draft no longer prepared');
  const draft=validateDraft(row as Parameters<typeof validateDraft>[0]);
  if(config.outbox.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(draft.to)))
    throw Error('Recipient blocked before publication');
  const checked=verifyOwnerGrant(g,signature,{publicKey:config.publicKey,expectedOwner:config.expectedOwner,draft,pdf:bytes,now:now()});
  if(checked.nonce!==reserved.nonce||JSON.stringify(checked.approval)!==JSON.stringify(reserved.approval))
    throw Error('Reserved presentation changed');
  config.publish(checked.approval,bytes);
  return {state:'staged' as const,draftId:g.draftId,draftDigest:g.draftDigest,expiresAt:checked.approval.expiresAt,attachment:checked.approval.attachment??null};
}
