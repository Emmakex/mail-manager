// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import * as z from 'zod/v4';
import type {McpServer} from '@modelcontextprotocol/server';
export const ledgerContactSchema=z.strictObject({to:z.email().max(254).regex(/^[^\s,;<>]+$/),leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/)});
export const ledgerReceiptSchema=z.strictObject({id:z.uuid()});
export type LedgerReads={
  contact(input:z.infer<typeof ledgerContactSchema>):Promise<unknown>;
  receipt(input:z.infer<typeof ledgerReceiptSchema>):Promise<unknown>;
};
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const _meta={securitySchemes:[{type:'oauth2',scopes:['mail:read']}]};
const reply=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
async function safe(fn:()=>Promise<unknown>){try{return reply(await fn());}catch{return {...reply({error:'Ledger query unavailable'}),isError:true};}}
export function registerLedgerReads(mcp:McpServer,ledger:LedgerReads){
  mcp.registerTool('mail_check_contact',{description:'Read exact recipient suppression and lead or recipient reservation in the shared ledger. Not consent, CRM verification or send authorization. No mutation.',inputSchema:ledgerContactSchema,annotations,_meta},async input=>safe(()=>ledger.contact(input)));
  mcp.registerTool('mail_get_receipt',{description:'Read persistent submission state of one existing draft by UUID. SMTP acceptance is not delivery confirmation. Never automatically retry uncertain or sending states.',inputSchema:ledgerReceiptSchema,annotations,_meta},async input=>safe(()=>ledger.receipt(input)));
}
