// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import type {PdfReceiptReader} from './pdf-pilot-receipts.ts';
export function registerPdfReceipt(mcp:McpServer,read:PdfReceiptReader){
  mcp.registerTool('mail_get_pdf_receipt',{
    description:'Read the persistent redacted result of one exact PDF diagnostic by its returned reviewId. Verified means the worker confirmed SHA-256 and size. Uncertain or not_found does not prove that no transfer occurred. No retry, network access, attachment or send.',
    inputSchema:z.strictObject({reviewId:z.string().regex(/^[a-f0-9]{64}$/)}),
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    _meta:{securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({reviewId})=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(read(reviewId))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'PDF receipt unavailable. Do not retry the transfer.'}]};}
  });
}
