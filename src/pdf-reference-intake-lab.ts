// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline synthetic intake only; never accepts a caller-provided digest or permit.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {pdfReferenceSchema,parsePdfReferenceUrl} from './pdf-reference-only.ts';
import type {PdfOwnerReviewLab} from './pdf-owner-review-lab.ts';
type Reference=Readonly<z.infer<typeof pdfReferenceSchema>>;
const deny=()=>Error('PDF laboratory intake unavailable.');
export class PdfReferenceIntakeLab{
  readonly #owner:Pick<PdfOwnerReviewLab,'prepareSynthetic'>;
  readonly #clock:()=>number;
  readonly #key=randomBytes(32);
  #armed?:Readonly<{commitment:Buffer;digest:string;expiresAt:number}>;
  #closed=false;
  constructor(owner:Pick<PdfOwnerReviewLab,'prepareSynthetic'>,clock:()=>number=Date.now){this.#owner=owner;this.#clock=clock;}
  #reference(raw:unknown):Reference{
    const p=pdfReferenceSchema.parse(raw),u=parsePdfReferenceUrl(p.download_url);
    if(p.mime_type!=='application/pdf'||! /\.(?:test|invalid)$/.test(u.hostname))throw deny();
    return Object.freeze(p);
  }
  #commit(p:Reference){
    return createHmac('sha256',this.#key).update(JSON.stringify(['pdf-intake-lab-v1',p.download_url,p.file_id,p.mime_type,p.file_name??null])).digest();
  }
  // Trusted private harness only. An MCP call cannot arm or supply the expected digest.
  armSynthetic(raw:unknown,digest:string,expiresAt:number){
    const now=this.#clock();
    if(this.#closed||this.#armed||!Number.isSafeInteger(now)||now<0||! /^[a-f0-9]{64}$/.test(digest)||!Number.isSafeInteger(expiresAt)||expiresAt<=now||expiresAt-now>300000)throw deny();
    this.#armed=Object.freeze({commitment:this.#commit(this.#reference(raw)),digest,expiresAt});
  }
  acceptSynthetic(raw:unknown){
    try{
      const armed=this.#armed;
      if(this.#closed||!armed)throw deny();
      // One attempt even on mismatch; no replacement from untrusted input.
      this.#armed=undefined;
      const now=this.#clock(),p=this.#reference(raw);
      if(!Number.isSafeInteger(now)||now<0||now>=armed.expiresAt||!timingSafeEqual(armed.commitment,this.#commit(p)))throw deny();
      const plan=this.#owner.prepareSynthetic(p,armed.digest,armed.expiresAt);
      return {reviewId:plan.reviewId,reviewPath:'/owner/pdf-review?reviewId='+plan.reviewId,expiresAt:plan.expiresAt,syntheticOnly:true,
        destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
    }catch{throw deny();}
  }
  close(){this.#closed=true;this.#armed=undefined;this.#key.fill(0);}
}
export type PdfIntakeReceipt=ReturnType<PdfReferenceIntakeLab['acceptSynthetic']>;
export type PdfIntakeAdapter={acceptSynthetic:(raw:unknown)=>PdfIntakeReceipt|Promise<PdfIntakeReceipt>};
export function registerPdfIntakeLab(mcp:McpServer,intake:PdfIntakeAdapter){
  mcp.registerTool('mail_prepare_pdf_review_lab',{
    description:'Synthetic-only reference intake for a privately pre-armed exact test fixture. No live hosts, download, commercial approval or sending. Do not retry. The owner must review independently.',
    inputSchema:z.strictObject({pdf:pdfReferenceSchema}),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{'openai/fileParams':['pdf'],securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}
  },async({pdf})=>{
    try{return {content:[{type:'text' as const,text:JSON.stringify(await intake.acceptSynthetic(pdf))}]};}
    catch{return {isError:true,content:[{type:'text' as const,text:'PDF laboratory intake unavailable.'}]};}
  });
}
