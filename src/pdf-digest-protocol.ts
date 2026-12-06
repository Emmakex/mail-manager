// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// No file ID, filename, storage path or PDF bytes cross the digest socket.
import * as z from 'zod/v4';
import {MAX_PDF} from './reviewed-send.ts';
export const pdfDigestRequest=z.strictObject({download_url:z.string().min(1).max(8192),mime_type:z.literal('application/pdf').optional()});
export const pdfDigestResult=z.strictObject({size:z.number().int().min(5).max(MAX_PDF),sha256:z.string().regex(/^[a-f0-9]{64}$/),mime:z.literal('application/pdf'),bytesRetrieved:z.literal(true),attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)});
export type PdfDigestRequest=z.infer<typeof pdfDigestRequest>;
export type PdfDigestResult=z.infer<typeof pdfDigestResult>;
export type PdfDigest=(request:PdfDigestRequest)=>Promise<PdfDigestResult>;
export const PDF_DIGEST_LIMIT=16384;
