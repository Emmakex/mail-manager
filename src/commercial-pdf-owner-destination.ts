// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private destination authorization handoff. No HTTP route, socket, DNS,
// systemd activation, file retrieval, email approval or SMTP. Browser adapter
// must enforce existing Origin/cookie/CSRF checks. Root independently obtains
// the capture, allowlist and DNS snapshot; never trusts browser-supplied inputs.
import {createHmac,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';
import {planCommercialDestination,issueReviewedCommercialPermit} from './commercial-pdf-destination-review.ts';
import {parseCommercialPdfCapturePolicy} from './commercial-pdf-captured-flow.ts';
import type {OwnerSessions} from './owner-review-session.ts';
const deny=()=>Error('Commercial PDF destination authorization unavailable.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const decision=z.strictObject({purpose:z.literal('commercial-pdf-owner-destination-v1'),reviewId:hex,
  planDigest:hex,address:z.string().min(7).max(15),issuedAt:z.number().int().nonnegative(),
  expiresAt:z.number().int().positive(),permitExpiresAt:z.number().int().positive()});
const envelope=z.strictObject({decision,mac:hex});
type Decision=z.infer<typeof decision>;
type Inputs={policy:unknown;capture:unknown;hosts:unknown;snapshot:unknown};
function mac(key:Buffer,d:Decision){
  if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
  return createHmac('sha256',key).update('mail-owner-pdf-destination-v1\\0').update(JSON.stringify(d)).digest();
}
function plan(inputs:Inputs,now:number){
  return planCommercialDestination(inputs.policy,inputs.capture,inputs.hosts,inputs.snapshot,now);
}
function time(now:number){if(!Number.isSafeInteger(now)||now<0)throw deny();}
export function previewOwnerPdfDestination(sessions:OwnerSessions,token:unknown,inputs:Inputs,address:string,now=Date.now()){
  time(now);
  if(!sessions.authenticated(token))throw deny();
  const p=plan(inputs,now);
  if(!p.addresses.includes(address)||p.expiresAt<=now)throw deny();
  const action={purpose:'pdf-destination-decide' as const,reviewId:p.binding.reviewId,planDigest:p.planDigest,address};
  return {plan:p,address,csrf:sessions.issue(token,action,p.expiresAt)};
}
export function authorizeOwnerPdfDestination(sessions:OwnerSessions,token:unknown,csrf:unknown,inputs:Inputs,address:string,key:Buffer,now=Date.now()){
  time(now);
  const p=plan(inputs,now),policy=parseCommercialPdfCapturePolicy(inputs.policy,now);
  const lease=sessions.capturePdfLabSession(token);
  if(!p.addresses.includes(address)||p.expiresAt<=now||!lease.active())throw deny();
  const d=decision.parse({purpose:'commercial-pdf-owner-destination-v1',reviewId:p.binding.reviewId,
    planDigest:p.planDigest,address,issuedAt:now,expiresAt:Math.min(p.expiresAt,lease.deadline),
    permitExpiresAt:Math.min(policy.expiresAt,lease.deadline)});
  if(d.expiresAt<=now||d.permitExpiresAt<=now)throw deny();
  // This key is dedicated to the owner-to-provisioner boundary; do not reuse
  // the storage worker key or expose this envelope via browser/MCP.
  const signature=mac(key,d).toString('hex');
  if(!sessions.consume(token,csrf,{purpose:'pdf-destination-decide',reviewId:d.reviewId,planDigest:d.planDigest,address})||!lease.active())throw deny();
  return {decision:d,mac:signature};
}
// Trusted private root-side verifier. Valid signature does not establish
// OS isolation or storage consent. Consume the review in the durable journal
// before activation, under the shared lock. Never retry a consumed review.
export function verifyOwnerPdfDestination(raw:unknown,inputs:Inputs,key:Buffer,now=Date.now()){
  time(now);
  const e=envelope.parse(raw),d=e.decision;
  if(!timingSafeEqual(mac(key,d),Buffer.from(e.mac,'hex'))||
    d.issuedAt>now||d.expiresAt<=now||d.expiresAt-d.issuedAt>60000||
    d.permitExpiresAt<=now||d.permitExpiresAt-d.issuedAt>900000)throw deny();
  const p=plan(inputs,now);
  if(d.reviewId!==p.binding.reviewId||d.planDigest!==p.planDigest||d.expiresAt>p.expiresAt||!p.addresses.includes(d.address))throw deny();
  return issueReviewedCommercialPermit(inputs.policy,inputs.capture,inputs.hosts,inputs.snapshot,
    {purpose:'commercial-pdf-destination-selection-v1',planDigest:d.planDigest,address:d.address,expiresAt:d.permitExpiresAt},now);
}
