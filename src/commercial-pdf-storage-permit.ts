// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Exact, independently provisioned storage permit. No runtime DNS or caller-selected destination.
import * as z from 'zod/v4';
import {commercialPdfBindingSchema,type CommercialPdfBinding} from './commercial-pdf-stage.ts';
import {commercialReferenceCommitment} from './commercial-pdf-worker.ts';
import {parsePdfReferenceUrl,publicPdfIpv4,reviewedPdfTarget} from './chatgpt-pdf-download.ts';
const deny=()=>Error('Commercial PDF permit unavailable.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const schema=z.strictObject({purpose:z.literal('commercial-pdf-storage-permit-v1'),binding:commercialPdfBindingSchema,
  referenceCommitment:hex,host:z.string().min(1).max(253),address:z.string(),expiresAt:z.number().int().positive()});
export type CommercialStoragePermit=z.infer<typeof schema>;
export function parseCommercialStoragePermit(raw:unknown,now=Date.now()){
  const p=schema.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||p.expiresAt<=now||p.expiresAt-now>900000||
     p.expiresAt>p.binding.expiresAt||p.binding.expiresAt-now>3600000||
     parsePdfReferenceUrl('https://'+p.host+'/').hostname!==p.host||
     /\.(?:test|invalid)$/.test(p.host)||!publicPdfIpv4(p.address))throw deny();
  return p;
}
export function checkCommercialStoragePermit(raw:unknown,reference:string,binding:CommercialPdfBinding,deadline:number,now=Date.now()){
  const p=parseCommercialStoragePermit(raw,now);
  if(JSON.stringify(commercialPdfBindingSchema.parse(binding))!==JSON.stringify(p.binding)||
     commercialReferenceCommitment(reference)!==p.referenceCommitment||
     !Number.isSafeInteger(deadline)||deadline<=now||deadline>p.expiresAt)throw deny();
  reviewedPdfTarget(reference,p.host);
  return p;
}
