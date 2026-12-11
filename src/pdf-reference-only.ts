// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Reference-only diagnostic; no download, reservation, approval or send.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
const dnsName=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const denied=()=>Error('PDF reference or download rejected');
export function parsePdfReferenceUrl(raw:string){
  if(typeof raw!=='string'||raw.length>8192||/[\x00-\x20\x7f\\#]/.test(raw)||!raw.startsWith('https://'))throw denied();
  const u=new URL(raw);
  if(u.href!==raw||u.protocol!=='https:'||u.port||u.username||u.password||!dnsName.test(u.hostname))throw denied();
  return u;
}
export const pdfReferenceSchema=z.strictObject({
  download_url:z.string().min(1).max(8192),
  file_id:z.string().min(1).max(512),
  mime_type:z.string().max(128).optional(),
  file_name:z.string().max(512).optional()
});
export function registerPdfReference(mcp:McpServer){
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

