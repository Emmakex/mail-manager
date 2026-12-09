// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Reference-only diagnostic; no download, reservation, approval or send.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {parsePdfReferenceUrl} from './chatgpt-pdf-download.ts';
import {pdfDigestRequest,pdfDigestResult,type PdfDigest} from './pdf-digest-protocol.ts';
export const pdfReferenceSchema=z.strictObject({
  download_url:z.string().min(1).max(8192),
  file_id:z.string().min(1).max(512),
  mime_type:z.string().max(128).optional(),
  file_name:z.string().max(512).optional()
});
export function registerPdfReference(mcp:McpServer){
  registerCommercialPdfReferenceInspection(mcp);
  mcp.registerTool('mail_check_pdf_reference',{
    description:'Reference-only diagnostic for the exact PDF selected explicitly by the owner from ChatGPT. Use the actual host-provided PDF file parameter; never invent a file ID or URL. No download, storage, CRM reservation, approval or send.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema}),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({pdf})=>{
    try{
      parsePdfReferenceUrl(pdf.download_url);
      if(pdf.mime_type!==undefined&&pdf.mime_type!=='application/pdf')throw Error('format');
      return {content:[{type:'text' as const,text:JSON.stringify({referenceReceived:true,declaredPdfMime:pdf.mime_type??null,bytesRetrieved:false,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false})}]};
    }catch{return {isError:true,content:[{type:'text' as const,text:'PDF reference rejected or unavailable.'}]};}
  });
}

export function registerPdfDigest(mcp:McpServer,digest:PdfDigest){
  mcp.registerTool('mail_check_pdf_bytes',{
    description:'Explicit digest-only diagnostic of the exact host-supplied PDF selected by the owner. Never invent file references. Requires an active private destination permit. Returns size and SHA-256 only; no storage, draft reservation, approval or sending. Do not retry automatically.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema}),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:false,openWorldHint:true},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({pdf})=>{
    try{
      parsePdfReferenceUrl(pdf.download_url);
      const input=pdfDigestRequest.parse({download_url:pdf.download_url,...(pdf.mime_type===undefined?{}:{mime_type:pdf.mime_type})});
      const result=pdfDigestResult.parse(await digest(input));
      return {content:[{type:'text' as const,text:JSON.stringify(result)}]};
    }catch{return {isError:true,content:[{type:'text' as const,text:'PDF byte diagnostic unavailable. Do not retry automatically.'}]};}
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
