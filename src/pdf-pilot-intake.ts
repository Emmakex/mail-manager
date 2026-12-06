// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Optional reference-only pilot intake: explicit selection, no download tool.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {pdfReferenceSchema} from './pdf-reference-only.ts';
import {pilotReviewReceipt,type PilotReviewReceipt} from './pdf-pilot-protocol.ts';
export type PilotIntake={offer:(raw:unknown)=>PilotReviewReceipt|Promise<PilotReviewReceipt>};
export function registerPdfPilotIntake(mcp:McpServer,intake:PilotIntake){
  mcp.registerTool('mail_prepare_pdf_review',{
    description:'Prepare one PDF digest diagnostic from the exact PDF explicitly selected by the owner. Never invent file references. Independent owner browser approval is required before any transfer. No attachment storage, commercial approval or sending. Do not retry automatically.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema}),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({pdf})=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(pilotReviewReceipt.parse(await intake.offer(pdf)))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'PDF pilot unavailable. Do not retry.'}]};}
  });
}
