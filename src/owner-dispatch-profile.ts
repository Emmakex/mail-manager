// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Operator-selected profiles; never sourced from a browser form or MCP call.
import * as z from 'zod/v4';
import {dedicatedGroups,type DedicatedGroup} from './config.ts';
import {suppressionKey,lookupDraftRow,type Draft,type Outbox} from './outbox.ts';
import {reviewedSchema,type ReviewedApproval} from './reviewed-send.ts';
import {dispatchCommitment} from './owner-reviewed-dispatch.ts';
const deny=()=>Error('Dispatch profile denied; reconcile before another decision.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export type DispatchProfile={kind:'internal-pilot';id:string;digest:string}|{kind:'commercial-reviewed';brands:readonly DedicatedGroup[]};
export function parseDispatchProfile(env:NodeJS.ProcessEnv):DispatchProfile{
  if(env.MAIL_OWNER_DISPATCH_ENABLED!=='1')throw deny();
  const mode=env.MAIL_OWNER_DISPATCH_PROFILE??'internal-pilot';
  if(mode==='internal-pilot'){
    if(env.MAIL_OWNER_DISPATCH_COMMERCIAL_BRANDS!==undefined)throw deny();
    return {kind:mode,id:z.uuid().parse(env.MAIL_OWNER_DISPATCH_PILOT_ID),digest:hex.parse(env.MAIL_OWNER_DISPATCH_PILOT_DIGEST)};
  }
  if(mode!=='commercial-reviewed'||env.MAIL_OWNER_DISPATCH_PILOT_ID!==undefined||
    env.MAIL_OWNER_DISPATCH_PILOT_DIGEST!==undefined)throw deny();
  const brands=z.array(z.enum(dedicatedGroups)).min(1).max(3).parse(env.MAIL_OWNER_DISPATCH_COMMERCIAL_BRANDS?.split(','));
  if(new Set(brands).size!==brands.length)throw deny();
  return {kind:mode,brands:Object.freeze(brands)};
}
export function assertDispatchProfile(profile:DispatchProfile,draft:Draft,raw:unknown,configuredSender:string,ownAddresses:readonly string[]){
  const manifest=reviewedSchema.parse(raw);
  if(manifest.id!==draft.id||manifest.digest!==draft.digest||draft.from!==configuredSender)throw deny();
  if(profile.kind==='internal-pilot'){
    if(draft.thread||draft.id!==profile.id||draft.digest!==profile.digest||draft.to!==configuredSender)throw deny();
    return;
  }
  if(!profile.brands.includes(draft.brand)||ownAddresses.some(a=>a.toLowerCase()===draft.to.toLowerCase())||
     draft.to.toLowerCase()===configuredSender.toLowerCase())throw deny();
}
// Called only after exact grant, root manifest and PDF validation, before the
// existing atomic Outbox claim. A crash after reservation is fail-closed.
// Never store a signed grant/MAC or allow a second commercial reservation.
export function reserveCommercialDispatch(box:Outbox,draft:Draft,manifest:ReviewedApproval,now=Date.now()){
  const m=reviewedSchema.parse(manifest);
  if(m.id!==draft.id||m.digest!==draft.digest||!Number.isSafeInteger(now)||now<0||m.expiresAt<=now)throw deny();
  box.db.exec("CREATE TABLE IF NOT EXISTS owner_commercial_dispatch_attempts(draft_id TEXT PRIMARY KEY,manifest_commitment TEXT NOT NULL,consumed_at INTEGER NOT NULL) STRICT;");
  box.assertAllowed(draft);
  const {table}=lookupDraftRow(box.db,draft.id);
  const result=box.db.prepare("INSERT INTO owner_commercial_dispatch_attempts SELECT id,?,? FROM "+table+" WHERE id=? AND digest=? AND status='prepared' AND message_id IS NULL AND NOT EXISTS (SELECT 1 FROM suppression WHERE recipient_hash=?) ON CONFLICT DO NOTHING").run(dispatchCommitment(m),now,draft.id,draft.digest,suppressionKey(draft.to));
  if(result.changes!==1)throw deny();
}
