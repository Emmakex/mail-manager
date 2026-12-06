// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline separated-worker contract, never exposed as an MCP tool.
import * as z from 'zod/v4';
import {MAX_PDF} from './reviewed-send.ts';
import {parsePdfReferenceUrl} from './pdf-reference-only.ts';
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const separatedPdfRequest=z.strictObject({
  download_url:z.string().min(1).max(8192),host:z.string().max(253),
  expectedSha256:hash,expiresAt:z.number().int().positive(),mime:z.literal('application/pdf')
}).refine(v=>{try{return parsePdfReferenceUrl(v.download_url).hostname===v.host&&/\.(?:test|invalid)$/.test(v.host);}catch{return false;}});
export type SeparatedPdfRequest=z.infer<typeof separatedPdfRequest>;
export const separatedPdfReceipt=z.strictObject({
  syntheticIntegrityVerified:z.literal(true),size:z.number().int().min(5).max(MAX_PDF),sha256:hash,mime:z.literal('application/pdf'),
  destinationApproved:z.literal(false),provenanceVerified:z.literal(false),bytesRetrieved:z.literal(false),
  attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)
});
