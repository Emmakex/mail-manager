// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Loopback-only integration candidate. Deliberately never imports the mail tool factory.
import {createServer} from 'node:http';
import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import type {ResourcePolicy} from './oauth-resource.ts';
import {registerMailboxReads,type MailboxReads} from './mailbox-read-tools.ts';
import {registerLedgerReads,type LedgerReads} from './ledger-read-tools.ts';
import {registerCrmPrepare,type CrmPrepare} from './crm-prepare-tool.ts';
import {registerCrmReply,type CrmReplyPrepare} from './crm-prepare-tool.ts';

import {registerCommercialPdfCapture,type CommercialPdfCaptureIntake} from './commercial-pdf-capture-tool.ts';
import {registerCommercialPdfOffer,type CommercialPdfIntake} from './commercial-pdf-intake-tool.ts';
import {registerPdfReceipt} from './pdf-receipt-tool.ts';
import type {PdfReceiptReader} from './pdf-pilot-receipts.ts';
import {registerPdfPilotIntake,type PilotIntake} from './pdf-pilot-intake.ts';
import type {PdfDigest} from './pdf-digest-protocol.ts';
import {registerPdfIntakeLab,type PdfIntakeAdapter} from './pdf-reference-intake-lab.ts';
import {registerPdfReference,registerPdfDigest,registerCommercialPdfReferenceInspection} from './pdf-reference-tool.ts';

export function makeStatusLab(policy:ResourcePolicy,reads?:MailboxReads,ledger?:LedgerReads,prepare?:CrmPrepare,pdfReference=false,pdfDigest?:PdfDigest,pdfIntake?:PdfIntakeAdapter,pdfPilot?:PilotIntake,pdfReceipt?:PdfReceiptReader,commercialPdf?:CommercialPdfIntake,commercialCapture?:CommercialPdfCaptureIntake,prepareReply?:CrmReplyPrepare){
  if(prepareReply&&!prepare)throw Error('Reply requires existing preparation scope and broker');
  if(commercialCapture&&(!prepare||commercialPdf||pdfPilot||pdfDigest||pdfIntake))throw Error('Separate commercial capture mode required');
  if(commercialPdf&&(!prepare||pdfPilot||pdfDigest||pdfIntake))throw Error('Separate commercial preparation mode required');
  if(pdfPilot&&(pdfIntake||pdfDigest||!pdfReference))throw Error('Separate PDF pilot required');
  if(pdfIntake&&(pdfDigest||!pdfReference))throw Error('Isolated PDF intake required');
  if(pdfDigest&&!pdfReference)throw Error('PDF reference diagnostic required');
  if(prepare&&!policy.metadata().scopes_supported.includes('mail:prepare'))throw Error('Preparation scope disabled');
  const makeHandler=(write:boolean)=>createMcpHandler(()=>{
    const mcp=new McpServer({name:'mail-manager-connection',version:'0.1.0'});
    mcp.registerTool('mail_get_status',{description:'Verify authenticated connection only. No mailbox or sending access.',inputSchema:z.strictObject({}),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},_meta:{securitySchemes:[{type:'oauth2',scopes:['mail:read']}]}},
      async()=>({content:[{type:'text' as const,text:JSON.stringify({service:'mail-manager',mode:'connection-check',mailboxAccess:!!reads,sendingEnabled:false})}]}));
    if(pdfReference)registerPdfReference(mcp);
    if(pdfDigest)registerPdfDigest(mcp,pdfDigest);
    if(pdfIntake)registerPdfIntakeLab(mcp,pdfIntake);
    if(pdfPilot)registerPdfPilotIntake(mcp,pdfPilot);
    if(pdfReceipt)registerPdfReceipt(mcp,pdfReceipt);
    if((commercialPdf||commercialCapture)&&!pdfReference)registerCommercialPdfReferenceInspection(mcp);
    if(commercialPdf)registerCommercialPdfOffer(mcp,write?{intake:commercialPdf}:{challenge:'Bearer resource_metadata="'+policy.metadataUrl+'", error="insufficient_scope", scope="mail:read mail:prepare"'});
    if(commercialCapture)registerCommercialPdfCapture(mcp,write?{intake:commercialCapture}:{challenge:'Bearer resource_metadata="'+policy.metadataUrl+'", error="insufficient_scope", scope="mail:read mail:prepare"'});
    if(reads)registerMailboxReads(mcp,reads);
    if(ledger)registerLedgerReads(mcp,ledger);
    if(prepare)registerCrmPrepare(mcp,write?{prepare}:{challenge:'Bearer resource_metadata="'+policy.metadataUrl+'", error="insufficient_scope", error_description="Authorize CRM draft preparation", scope="mail:read mail:prepare"'});
    if(prepareReply)registerCrmReply(mcp,write?{prepareReply}:{challenge:'Bearer resource_metadata="'+policy.metadataUrl+'", error="insufficient_scope", scope="mail:read mail:prepare"'});
    return mcp;
  });
  const handler=makeHandler(false),writeHandler=prepare?makeHandler(true):undefined;
  const dispatch=toNodeHandler(handler),writeDispatch=writeHandler?toNodeHandler(writeHandler):undefined;
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192},(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    const deny=(status:number)=>{res.statusCode=status;res.end();};
    void (async()=>{
      const addr=server.address();
      if(!addr||typeof addr==='string'||addr.address!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||
        req.headers.host!=='127.0.0.1:'+addr.port||req.headers.origin!==undefined)return deny(403);
      if(req.method==='GET'&&req.url===new URL(policy.metadataUrl).pathname){
        res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(policy.metadata()));
      }
      if(req.url!=='/mcp/mail-manager')return deny(404);
      if(req.headersDistinct.authorization?.length&&req.headersDistinct.authorization.length!==1)return deny(400);
      const auth=await policy.authorize(req.headers.authorization);
      if(!auth.ok){res.setHeader('WWW-Authenticate',auth.challenge);return deny(auth.status);}
      if(req.method!=='POST'){res.setHeader('Allow','POST');return deny(405);}
      if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''))return deny(415);
      const length=req.headers['content-length'];
      if(typeof length!=='string'||!/^\d+$/.test(length)||Number(length)>65536)return deny(413);
      if(req.headers['transfer-encoding']!==undefined)return deny(400);
      await (auth.canPrepare&&writeDispatch?writeDispatch:dispatch)(req,res);
    })().catch(()=>{if(!res.headersSent)res.statusCode=500;res.end();});
  });
  server.maxConnections=16;server.keepAliveTimeout=5000;
  server.on('close',()=>{void handler.close();if(writeHandler)void writeHandler.close();});
  return server;
}
