// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// CRM reference only: callers cannot supply raw email content or a recipient.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
export const crmPrepareSchema=z.strictObject({brand:z.enum(['kairoseth','iaempleado','fliparas']),outreach:z.string().regex(/^OUT-[0-9]{4,12}$/),snapshot:z.string().regex(/^[a-f0-9]{64}$/)});
export type CrmPrepareInput=z.infer<typeof crmPrepareSchema>;
export type CrmPrepare=(input:CrmPrepareInput)=>Promise<unknown>;
const preparedSchema=z.strictObject({
  outreach:z.string().regex(/^OUT-[0-9]{4,12}$/),snapshot:z.string().regex(/^[a-f0-9]{64}$/),
  leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),marca:z.enum(['kairoseth','iaempleado','fliparas']),
  draft_id:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),estado:z.literal('prepared'),envio_autorizado:z.literal(false)
});
type PrepareAccess={prepare:CrmPrepare;challenge?:never}|{prepare?:never;challenge:string};
export function registerCrmPrepare(mcp:McpServer,access:PrepareAccess){
  mcp.registerTool('mail_prepare_draft',{description:'Reserve one existing verified CRM outreach draft by exact snapshot. Explicit request only; never approve or send. Do not retry an uncertain reservation. No raw recipient or email body accepted.',inputSchema:crmPrepareSchema,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{securitySchemes:[{type:'oauth2',scopes:['mail:read','mail:prepare']}]}},
    async input=>{
      // A read-token handler has no broker reference. The challenge cannot reserve a draft.
      if(!access.prepare)return {isError:true,content:[{type:'text' as const,text:'Additional OAuth authorization is required to prepare a CRM draft. No reservation created.'}],_meta:{'mcp/www_authenticate':[access.challenge]}};
      try{
        const result=preparedSchema.parse(await access.prepare(input));
        if(result.outreach!==input.outreach||result.snapshot!==input.snapshot||result.marca!==input.brand)throw Error('reference mismatch');
        return {content:[{type:'text' as const,text:JSON.stringify(result)}]};
      }catch{return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:'Reservation not confirmed; inspect existing record before any further attempt',no_reintentar:true,envio_autorizado:false})}]};}
    });
}

// Reference-only reply preparation; shared existing gateway module.
export const replyReferenceSchema=z.strictObject({brand:crmPrepareSchema.shape.brand,reply:z.string().regex(/^REP-[0-9]{4,12}$/),snapshot:crmPrepareSchema.shape.snapshot});
export type ReplyReference=z.infer<typeof replyReferenceSchema>;
export type CrmReplyPrepare=(input:ReplyReference)=>Promise<unknown>;
const preparedReplySchema=z.strictObject({
  reply:replyReferenceSchema.shape.reply,snapshot:replyReferenceSchema.shape.snapshot,
  outreach:z.string().regex(/^OUT-[0-9]{4,12}$/),leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),
  marca:replyReferenceSchema.shape.brand,draft_id:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),
  estado:z.literal('prepared'),envio_autorizado:z.literal(false)
});
type Access={prepareReply:CrmReplyPrepare;challenge?:never}|{prepareReply?:never;challenge:string};
export function registerCrmReply(mcp:McpServer,access:Access){
  mcp.registerTool('mail_prepare_reply',{
    description:'Reserve one explicitly authorized CRM reply by exact snapshot and selected incoming message. Text only; never approve or send. Do not retry an uncertain reservation. No raw recipient, body or headers accepted.',
    inputSchema:replyReferenceSchema,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    _meta:{securitySchemes:[{type:'oauth2',scopes:['mail:read','mail:prepare']}]}
  },async input=>{
    if(!access.prepareReply)return {isError:true,content:[{type:'text' as const,text:'Additional OAuth authorization is required to prepare a CRM reply. No reservation created.'}],_meta:{'mcp/www_authenticate':[access.challenge]}};
    try{
      const result=preparedReplySchema.parse(await access.prepareReply(input));
      if(result.reply!==input.reply||result.snapshot!==input.snapshot||result.marca!==input.brand)throw Error('reference mismatch');
      return {content:[{type:'text' as const,text:JSON.stringify(result)}]};
    }catch{return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:'Reply reservation not confirmed; inspect existing record before any further attempt',no_reintentar:true,envio_autorizado:false})}]};}
  });
}
