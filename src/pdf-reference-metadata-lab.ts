// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline metadata-only candidate. Not registered in the production gateway.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {parsePdfReferenceUrl,pdfReferenceSchema} from './pdf-reference-only.ts';

export function observePdfReferenceMetadata(raw:unknown){
  try{
    const pdf=pdfReferenceSchema.parse(raw);
    const url=parsePdfReferenceUrl(pdf.download_url);
    if(pdf.mime_type!==undefined&&pdf.mime_type!=='application/pdf')throw Error('format');
    return {
      referenceReceived:true,
      observedHostname:url.hostname,
      declaredPdfMime:pdf.mime_type??null,
      destinationApproved:false,
      bytesRetrieved:false,
      provenanceVerified:false,
      attachmentStored:false,
      approvalCreated:false,
      sent:false
    } as const;
  }catch{throw Error('PDF reference rejected or unavailable.');}
}

export function registerPdfReferenceMetadata(mcp:McpServer){
  mcp.registerTool('mail_check_pdf_reference_metadata',{
    description:'Metadata-only laboratory diagnostic for the exact PDF explicitly selected by the owner from ChatGPT. Use the actual host-provided file parameter; never invent references. Returns the observed hostname only, not a trusted origin or destination permit. No network, download, storage, approval or send.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema}),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({pdf})=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(observePdfReferenceMetadata(pdf))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'PDF reference rejected or unavailable.'}]};}
  });
}
