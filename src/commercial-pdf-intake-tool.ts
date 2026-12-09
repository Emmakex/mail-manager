// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offer only: no retrieval, storage, approval or sending.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {pdfReferenceSchema,parsePdfReferenceUrl} from './pdf-reference-only.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const commercialPdfOfferInput=z.strictObject({pdf:pdfReferenceSchema,draftId:z.uuid(),draftDigest:hex});
export const commercialPdfOfferReceipt=z.strictObject({reviewId:hex,reviewPath:z.string().max(128),expiresAt:z.number().int().positive(),
  attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)})
  .refine(r=>r.reviewPath==='/owner/pdf-storage-start?reviewId='+r.reviewId);
export type CommercialPdfOfferReceipt=z.infer<typeof commercialPdfOfferReceipt>;
export type CommercialPdfIntake={offer:(raw:unknown)=>CommercialPdfOfferReceipt|Promise<CommercialPdfOfferReceipt>};
type Access={intake:CommercialPdfIntake;challenge?:never}|{intake?:never;challenge:string};
export function registerCommercialPdfOffer(mcp:McpServer,access:Access){
  mcp.registerTool('mail_prepare_commercial_pdf',{
    description:'Offer one explicitly selected host-provided PDF for one existing prepared draft ID and digest. Independent browser approval is required before transfer or storage. Never invent file references. No commercial approval or sending. Do not retry uncertain outcomes.',
    inputSchema:commercialPdfOfferInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read','mail:prepare']}]}
  },async input=>{
    if(!access.intake)return {isError:true,content:[{type:'text' as const,text:'Additional OAuth authorization is required. No PDF offered.'}],_meta:{'mcp/www_authenticate':[access.challenge]}};
    try{return {content:[{type:'text' as const,text:JSON.stringify(commercialPdfOfferReceipt.parse(await access.intake.offer(input)))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'Commercial PDF offer not confirmed. Do not retry automatically.'}]};}
  });
}

 
// Explicit, read-only inspection; no socket, no DNS, no network retrieval.
export function inspectCommercialPdfReference(raw:unknown){
  const {pdf,expectedFilename}=z.strictObject({pdf:pdfReferenceSchema,expectedFilename:z.string().min(1).max(255)}).parse(raw);
  const target=parsePdfReferenceUrl(pdf.download_url);
  return {referenceHost:target.hostname,mimeStatus:pdf.mime_type===undefined?'missing':pdf.mime_type==='application/pdf'?'pdf':'other',
    filenameStatus:pdf.file_name===undefined?'missing':pdf.file_name===expectedFilename?'matches':'different',
    bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false};
}
export function registerCommercialPdfReferenceInspection(mcp:McpServer){
  mcp.registerTool('mail_inspect_commercial_pdf_reference',{
    description:'Inspect the exact explicitly selected PDF reference before a commercial pilot. Returns hostname and MIME/filename match status only. No signed URL, file ID, DNS, download, storage, approval or send.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema,expectedFilename:z.string().min(1).max(255)}),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async input=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(inspectCommercialPdfReference(input))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'Commercial PDF reference unavailable.'}]};}
  });
}
