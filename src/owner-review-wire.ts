// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Shared, bounded wire format for the private Unix socket only.
import * as z from 'zod/v4';
import {MAX_PDF,validatePdf} from './reviewed-send.ts';
import {ownerGrantSchema,MANIFEST_TTL_MS} from './owner-review-grant.ts';
export const MAX_BROKER_INPUT=4*Math.ceil(MAX_PDF/3)+16384;
export const MAX_BROKER_RECEIPT=2048;
export const brokerRequestSchema=z.strictObject({
 grant:ownerGrantSchema,
 signature:z.string().regex(/^[A-Za-z0-9_-]{86}$/),
 pdf:z.string().max(4*Math.ceil(MAX_PDF/3)).regex(/^[A-Za-z0-9+/]*={0,2}$/)
});
const receiptSchema=z.strictObject({
 state:z.literal('staged'),draftId:z.uuid(),draftDigest:z.string().regex(/^[a-f0-9]{64}$/),
 expiresAt:z.number().int().positive()
});
export type BrokerReceipt=z.infer<typeof receiptSchema>;
export function encodeBrokerRequest(grant:unknown,signature:unknown,pdf:Buffer){
 const g=ownerGrantSchema.parse(grant);
 if(g.attachment)validatePdf(pdf,g.attachment);
 else if(pdf.length!==0)throw Error('Unexpected attachment bytes');
 const payload=Buffer.from(JSON.stringify(brokerRequestSchema.parse({grant:g,signature,pdf:pdf.toString('base64')})));
 if(payload.length>MAX_BROKER_INPUT)throw Error('Request too large');
 return payload;
}
export function decodeBrokerRequest(bytes:Buffer){
 if(bytes.length>MAX_BROKER_INPUT)throw Error('Request too large');
 const request=brokerRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
 const pdf=Buffer.from(request.pdf,'base64');
 if(pdf.length>MAX_PDF||pdf.toString('base64')!==request.pdf)throw Error('Noncanonical attachment');
 if(request.grant.attachment)validatePdf(pdf,request.grant.attachment);
 else if(pdf.length!==0)throw Error('Unexpected attachment bytes');
 return {grant:request.grant,signature:request.signature,pdf};
}
export function parseBrokerReceipt(bytes:Buffer,grant:unknown,now=Date.now()):BrokerReceipt{
 if(bytes.length>MAX_BROKER_RECEIPT)throw Error('Receipt too large');
 const g=ownerGrantSchema.parse(grant),r=receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
 if(r.draftId!==g.draftId||r.draftDigest!==g.draftDigest||r.expiresAt!==g.reviewedAt+MANIFEST_TTL_MS||r.expiresAt<=now)
  throw Error('Mismatched or expired staging receipt');
 return r;
}
