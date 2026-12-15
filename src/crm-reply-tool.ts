// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Public OAuth boundary: immutable CRM reference only, never raw email fields.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
import {replyReferenceSchema,type ReplyReference} from './reply-contract.ts';
export type CrmReplyPrepare=(input:ReplyReference)=>Promise<unknown>;
const preparedSchema=z.strictObject({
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
      const result=preparedSchema.parse(await access.prepareReply(input));
      if(result.reply!==input.reply||result.snapshot!==input.snapshot||result.marca!==input.brand)throw Error('reference mismatch');
      return {content:[{type:'text' as const,text:JSON.stringify(result)}]};
    }catch{return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:'Reply reservation not confirmed; inspect existing record before any further attempt',no_reintentar:true,envio_autorizado:false})}]};}
  });
}
