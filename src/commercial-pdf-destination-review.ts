// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline destination review primitives. No socket, DNS resolver, downloader,
// systemd mutation or authorization publisher. A future trusted private
// provisioner must supply its own exact host allowlist and fresh DNS snapshot.
import {createHash} from 'node:crypto';
import * as z from 'zod/v4';
import {commercialPdfCaptureReceipt,parseCommercialPdfCapturePolicy} from './commercial-pdf-captured-flow.ts';
import {parsePdfReferenceUrl,publicPdfIpv4} from './chatgpt-pdf-download.ts';
import {parseCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
const deny=()=>Error('Commercial PDF destination review unavailable.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const hostSchema=z.string().min(1).max(253).refine(h=>{
  try{return parsePdfReferenceUrl('https://'+h+'/').hostname===h&&!/\.(?:test|invalid)$/.test(h);}
  catch{return false;}
});
const address=z.string().refine(publicPdfIpv4);
const allowlistSchema=z.array(hostSchema).min(1).max(32);
const snapshotSchema=z.strictObject({host:hostSchema,addresses:z.array(address).min(1).max(32),resolvedAt:z.number().int().nonnegative()});
const selectionSchema=z.strictObject({purpose:z.literal('commercial-pdf-destination-selection-v1'),planDigest:hex,address,expiresAt:z.number().int().positive()});
const MAX_DNS_AGE=60000;
function exactHost(rawCapture:unknown,rawHosts:unknown){
  const capture=commercialPdfCaptureReceipt.parse(rawCapture),hosts=allowlistSchema.parse(rawHosts);
  if(new Set(hosts).size!==hosts.length||!hosts.includes(capture.referenceHost))throw deny();
  return capture.referenceHost;
}
// Before performing DNS, the provisioner must use the exact returned host.
// This is an independently configured exact-name list, not a suffix wildcard,
// an assertion of provider provenance or consent to retrieve bytes.
export function commercialDestinationHost(rawPolicy:unknown,rawCapture:unknown,rawHosts:unknown,now=Date.now()){
  const p=parseCommercialPdfCapturePolicy(rawPolicy,now),c=commercialPdfCaptureReceipt.parse(rawCapture);
  if(c.reviewId!==p.binding.reviewId||c.expiresAt!==p.expiresAt)throw deny();
  return exactHost(c,rawHosts);
}
export function planCommercialDestination(rawPolicy:unknown,rawCapture:unknown,rawHosts:unknown,rawSnapshot:unknown,now=Date.now()){
  const p=parseCommercialPdfCapturePolicy(rawPolicy,now),c=commercialPdfCaptureReceipt.parse(rawCapture);
  const host=commercialDestinationHost(p,c,rawHosts,now),s=snapshotSchema.parse(rawSnapshot);
  if(s.host!==host||s.resolvedAt>now||now-s.resolvedAt>=MAX_DNS_AGE||new Set(s.addresses).size!==s.addresses.length)throw deny();
  const plan={purpose:'commercial-pdf-destination-plan-v1' as const,binding:p.binding,referenceCommitment:c.referenceCommitment,host,
    addresses:[...s.addresses].sort(),resolvedAt:s.resolvedAt,expiresAt:Math.min(p.expiresAt,s.resolvedAt+MAX_DNS_AGE)};
  const planDigest=createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  return {...plan,planDigest};
}
// Selection is NOT a credential or proof of human consent. Call only after
// independent trusted review of the exact plan digest and selected address.
// Rebuild the plan from trusted inputs; never accept a browser-supplied plan.
export function issueReviewedCommercialPermit(rawPolicy:unknown,rawCapture:unknown,rawHosts:unknown,rawSnapshot:unknown,rawSelection:unknown,now=Date.now()){
  const p=parseCommercialPdfCapturePolicy(rawPolicy,now),plan=planCommercialDestination(p,rawCapture,rawHosts,rawSnapshot,now),s=selectionSchema.parse(rawSelection);
  if(s.planDigest!==plan.planDigest||!plan.addresses.includes(s.address)||s.expiresAt<=now||s.expiresAt>p.expiresAt)throw deny();
  return parseCommercialStoragePermit({purpose:'commercial-pdf-storage-permit-v1',binding:plan.binding,
    referenceCommitment:plan.referenceCommitment,host:plan.host,address:s.address,expiresAt:s.expiresAt},now);
}
