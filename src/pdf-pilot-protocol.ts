// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Disabled-by-default one-shot real PDF digest pilot; no attachment persistence.
import * as z from 'zod/v4';
import {parsePdfReferenceUrl,publicPdfIpv4,reviewedPdfTarget} from './chatgpt-pdf-download.ts';
import {MAX_PDF} from './reviewed-send.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const pilotOfferSchema=z.strictObject({pilotId:hex,expectedSha256:hex,expiresAt:z.number().int().positive()});
export type PilotOffer=Readonly<z.infer<typeof pilotOfferSchema>>;
export function parsePilotOffer(raw:unknown,now=Date.now()):PilotOffer{
  const p=pilotOfferSchema.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||p.expiresAt<=now||p.expiresAt-now>900000)throw Error('PDF pilot unavailable.');
  return Object.freeze(p);
}
export const pilotPermitSchema=pilotOfferSchema.extend({host:z.string().min(1).max(253),address:z.string()}).strict();
export type PilotPermit=Readonly<z.infer<typeof pilotPermitSchema>>;
export function parsePilotPermit(raw:unknown,now=Date.now()):PilotPermit{
  const p=pilotPermitSchema.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||p.expiresAt<=now||p.expiresAt-now>900000||
    parsePdfReferenceUrl('https://'+p.host+'/').hostname!==p.host||/\.(?:test|invalid)$/.test(p.host)||!publicPdfIpv4(p.address))throw Error('PDF pilot unavailable.');
  return Object.freeze(p);
}
export const pilotRequestSchema=z.strictObject({pilotId:hex,download_url:z.string().min(1).max(8192),host:z.string(),expectedSha256:hex,expiresAt:z.number().int().positive(),mime:z.literal('application/pdf')});
export type PilotRequest=z.infer<typeof pilotRequestSchema>;
export function parsePilotRequest(raw:unknown,permit:PilotPermit,now=Date.now()){
  const p=parsePilotPermit(permit,now),r=pilotRequestSchema.parse(raw);
  if(r.pilotId!==p.pilotId||r.host!==p.host||r.expectedSha256!==p.expectedSha256||r.expiresAt<=now||r.expiresAt>p.expiresAt)throw Error('PDF pilot unavailable.');
  reviewedPdfTarget(r.download_url,p.host);return r;
}
export const pilotDigestReceipt=z.strictObject({size:z.number().int().min(5).max(MAX_PDF),sha256:hex,mime:z.literal('application/pdf'),bytesRetrieved:z.literal(true),provenanceVerified:z.literal(false),attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)});
export type PilotDigestReceipt=z.infer<typeof pilotDigestReceipt>;
export type PilotDispatch=(request:PilotRequest,signal:AbortSignal)=>Promise<PilotDigestReceipt>;
export const pilotReviewReceipt=z.strictObject({reviewId:hex,reviewPath:z.string().max(128),observedHostname:z.string().min(1).max(253),expiresAt:z.number().int().positive(),syntheticOnly:z.literal(false),destinationApproved:z.literal(false),provenanceVerified:z.literal(false),bytesRetrieved:z.literal(false),attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)}).refine(r=>r.reviewPath==='/owner/review?pdfReviewId='+r.reviewId);
export type PilotReviewReceipt=z.infer<typeof pilotReviewReceipt>;
