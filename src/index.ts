// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Local stdio only; no HTTP listener or public ingress.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { loadConfig,listGroups,selectMailbox,resolveBrand } from './config.ts';
import { probe } from './probe.ts';

const config=loadConfig(process.env.MAIL_MANAGER_CONFIG);
const reply=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
const active=new Set<string>();
function createServer() {
  const server=new McpServer({name:'mail-manager',version:'0.1.0'});
  server.registerTool('mail_list_groups',{description:'List mailbox groups and local configuration readiness. No addresses or secrets returned.',inputSchema:z.strictObject({}),annotations:{readOnlyHint:true}},async()=>reply(listGroups(config)));
  server.registerTool('mail_probe',{description:'Test authenticated TLS IMAP access to INBOX in read-only mode and SMTP authentication. Does not send or modify messages.',inputSchema:z.strictObject({brand:z.enum(['emmake','escenora','gslhub','eduardoyauriluna','fliparas','iaempleado','kairoseth'])}),annotations:{readOnlyHint:true}},async({brand})=>{
    if(resolveBrand(brand)==='emmake') return reply({group:'emmake',transport:'external-gmail',status:'Use the existing authorized Gmail connection; no local credentials or probe.'});
    try {
      const account=selectMailbox(config,brand);
      if(active.has(account.group)) return {...reply({error:'Probe already running'}),isError:true};
      active.add(account.group);
      try { return reply({group:account.group,...await probe(account.mailbox,account.password)}); }
      finally { active.delete(account.group); }
    } catch { return {...reply({error:'Mailbox unavailable or unconfigured'}),isError:true}; }
  });
  return server;
}
void serveStdio(createServer);
