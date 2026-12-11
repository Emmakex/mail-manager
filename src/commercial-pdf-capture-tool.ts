// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Capture only. No permit provisioning, DNS, storage or send through MCP.
import type {McpServer} from '@modelcontextprotocol/server';
import {commercialPdfOfferInput} from './commercial-pdf-intake-tool.ts';
import {commercialPdfCaptureReceipt,type CommercialPdfCaptureReceipt} from './commercial-pdf-captured-flow.ts';
export type CommercialPdfCaptureIntake={capture:(raw:unknown)=>CommercialPdfCaptureReceipt|Promise<CommercialPdfCaptureReceipt>};
type Access={intake:CommercialPdfCaptureIntake;challenge?:never}|{intake?:never;challenge:string};
export function registerCommercialPdfCapture(mcp:McpServer,access:Access){
  mcp.registerTool('mail_capture_commercial_pdf',{
    description:'Capture exactly one explicitly selected host-provided PDF reference for an independently prepared draft and digest. In reusable mode supply attachment filename, exact byte size and SHA-256 from independently verified metadata; never guess them. Returns redacted destination review metadata only. No DNS, PDF download, storage, approval or sending. Do not retry uncertain outcomes or invent references.',
    inputSchema:commercialPdfOfferInput,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read','mail:prepare']}]}
  },async input=>{
    if(!access.intake)return {isError:true,content:[{type:'text' as const,text:'Additional OAuth authorization is required. No PDF captured.'}],_meta:{'mcp/www_authenticate':[access.challenge]}};
    try{return {content:[{type:'text' as const,text:JSON.stringify(commercialPdfCaptureReceipt.parse(await access.intake.capture(input)))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'Commercial PDF capture not confirmed. Do not retry automatically.'}]};}
  });
}
