// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offer only: no retrieval, storage, approval or sending.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {pdfReferenceSchema} from './pdf-reference-only.ts';
import {reviewedSchema} from './reviewed-send.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const commercialPdfOfferInput=z.strictObject({pdf:pdfReferenceSchema,draftId:z.uuid(),draftDigest:hex,attachment:reviewedSchema.shape.attachment.unwrap().optional()});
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
