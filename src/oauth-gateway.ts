// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Loopback gateway for status-only MCP. Public TLS termination is a separate deployment gate.
import {createServer,request as httpRequest,type IncomingHttpHeaders,type IncomingMessage,type ServerResponse,type Server} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {open,lstat,realpath,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {X509Certificate} from 'node:crypto';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createResourcePolicy} from './oauth-resource.ts';
import {createIntrospector} from './oauth-introspection.ts';
import {makeStatusLab} from './oauth-status-lab.ts';
import {createPdfReceiptReader} from './pdf-pilot-receipts.ts';
import {createPdfCommercialIntakeClient,createPdfCommercialCaptureClient} from './commercial-pdf-intake-socket.ts';
import {createPdfPilotIntakeClient} from './pdf-pilot-intake-socket.ts';
import {createMailboxReadClient} from './mailbox-read-client.ts';
import {createLedgerReadClient} from './ledger-read-client.ts';
import {createCrmPrepareClient,createCrmReplyClient,CRM_PREPARE_SOCKET} from './crm-prepare-client.ts';
import {gatewayConfig,paths,authorizationMetadata,selectGatewayRoute,validGatewayForm,allowedIssuerRedirect} from './oauth-gateway-routing.ts';
import {makeConnectionTrace,makeOAuthLifecycleAudit} from './oauth-connection-trace.ts';

function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('invalid configuration');return v as Record<string,unknown>;}
async function privateJson(path:string){
  const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=await f.stat();
    if(!s.isFile()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||s.size>16384)throw Error('unsafe configuration');
    const b=Buffer.alloc(16385),{bytesRead}=await f.read(b,0,b.length,0);
    if(bytesRead>16384)throw Error('configuration limit');
    return obj(JSON.parse(b.subarray(0,bytesRead).toString('utf8')));
  }finally{await f.close();}
}
export async function readGatewayConfig(dir:string,allowPrepare=false){
  const d=await lstat(dir);
  if(!d.isDirectory()||d.uid!==process.getuid?.()||(d.mode&0o077)!==0||await realpath(dir)!==resolve(dir))throw Error('unsafe configuration directory');
  const [p,i,plan]=await Promise.all(['resource-policy.json','introspection.json','plan.json'].map(n=>privateJson(join(dir,n))));
  if(typeof p.resource!=='string'||typeof plan.redirectUri!=='string')throw Error('invalid resource');
  const c=gatewayConfig(new URL(p.resource).origin,plan.redirectUri,allowPrepare);
  if(Object.keys(p).length!==4||p.resource!==c.resource||p.issuer!==c.issuer||p.clientId!==c.clientId||
    typeof p.subject!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.subject)||
    Object.keys(i).length!==3||i.endpoint!==c.issuer+'/protocol/openid-connect/token/introspect'||i.clientId!==c.resource||
    typeof i.clientSecret!=='string'||!/^[a-f0-9]{64}$/.test(i.clientSecret)||
    plan.resource!==c.resource||plan.issuer!==c.issuer||plan.realm!=='mail-manager'||plan.clientId!==c.clientId||
    plan.scope!=='mail:read'||plan.pkce!=='S256'||plan.tokenAuthentication!=='client_secret_basic'||plan.mailboxAccess!==false||plan.sendingEnabled!==false)
    throw Error('invalid gateway binding');
  return {c,policy:{resource:c.resource,issuer:c.issuer,clientId:c.clientId,subject:p.subject},introspection:{endpoint:i.endpoint,clientId:i.clientId,clientSecret:i.clientSecret}};
}
function copy(h:IncomingHttpHeaders,names:string[]){const result:IncomingHttpHeaders={};for(const k of names)if(h[k]!==undefined)result[k]=h[k];return result;}
function reply(res:ServerResponse,status:number,error:string){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify({error}));}
async function body(req:IncomingMessage){
  const parts:Buffer[]=[];let size=0;
  for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>65536)throw Error('body limit');parts.push(b);}
  return Buffer.concat(parts);
}
async function bind(s:Server,port:number){
  await new Promise<void>((ok,fail)=>{s.once('error',fail);s.listen(port,'127.0.0.1',()=>{s.off('error',fail);ok();});});
  const a=s.address();if(!a||typeof a==='string')throw Error('bind failed');return a.port;
}
async function close(s:Server){
  const done=new Promise<void>((ok,fail)=>s.close(e=>e?fail(e):ok()));s.closeAllConnections();await done;
}
export async function startMailGateway(dir:string,caPath:string,port=18082,prepareSocket=CRM_PREPARE_SOCKET){
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('invalid port');
  const allowPrepare=process.env.MAIL_OAUTH_PREPARE==='1';
  const {c,policy:pc,introspection}=await readGatewayConfig(dir,allowPrepare);
  if(allowPrepare){
    const socket=await lstat(prepareSocket);
    if(!socket.isSocket())throw Error('CRM prepare socket required');
    // CLI always uses fixed root-owned systemd socket. Only the in-process lab supplies a fixture path.
    if(prepareSocket===CRM_PREPARE_SOCKET&&(socket.uid!==0||(socket.mode&0o777)!==0o660||!process.getgroups?.().includes(socket.gid)))throw Error('unsafe CRM prepare socket');
  }
  const ca=await readFile(caPath),cert=new X509Certificate(ca);
  if(!cert.checkHost('localhost')||Date.parse(cert.validFrom)>Date.now()||Date.parse(cert.validTo)<Date.now()+600000)throw Error('private issuer certificate invalid');
  const tls={hostname:'127.0.0.1',port:18445,servername:'localhost',ca,rejectUnauthorized:true} as const;
  const upstreamHost='localhost:18445';
  const inspect=createIntrospector(introspection,async(input,init)=>{
    if(String(input)!==introspection.endpoint||init?.method!=='POST')throw Error('invalid introspection request');
    return await new Promise<Response>((ok,fail)=>{
      const h=Object.fromEntries(new Headers(init.headers).entries());
      const data=String(init.body??'');h.host=upstreamHost;h['content-length']=String(Buffer.byteLength(data));
      const r=httpsRequest({...tls,method:'POST',path:paths.introspection,headers:h,signal:init.signal??undefined},up=>{
        const parts:Buffer[]=[];let size=0;
        up.on('data',part=>{const b=Buffer.from(part);size+=b.length;if(size>32768){up.destroy(Error('response limit'));return;}parts.push(b);});
        up.on('error',fail);up.on('aborted',()=>fail(Error('upstream aborted')));
        up.on('end',()=>{try{ok(new Response(new Uint8Array(Buffer.concat(parts)),{status:up.statusCode??502,headers:{'content-type':String(up.headers['content-type']??'')}}));}catch(e){fail(e);}});
      });
      r.setTimeout(3000,()=>r.destroy(Error('timeout')));r.on('error',fail);r.end(data);
    });
  });
  const policy=createResourcePolicy(pc,inspect,Date.now,allowPrepare);
  const reads=process.env.MAIL_OAUTH_READS==='1'?createMailboxReadClient():undefined;
  const ledger=process.env.MAIL_OAUTH_LEDGER_READS==='1'?createLedgerReadClient():undefined;
  const prepare=allowPrepare?createCrmPrepareClient(prepareSocket):undefined;
  const replyFlag=process.env.MAIL_OAUTH_REPLY_PREPARE??'0';
  if(!['0','1'].includes(replyFlag)||replyFlag==='1'&&!prepare)throw Error('Invalid reply preparation mode');
  const prepareReply=replyFlag==='1'?createCrmReplyClient(prepareSocket):undefined;
  // Explicit reference-only opt-in. Never wire a digest client into this gateway.
  const pilotFlag=process.env.MAIL_OAUTH_PDF_PILOT??'0';
  if(pilotFlag!=='0'&&pilotFlag!=='1')throw Error('invalid PDF pilot flag');
  const pilot=pilotFlag==='1'?createPdfPilotIntakeClient():undefined;
  const receiptFlag=process.env.MAIL_OAUTH_PDF_RECEIPTS??'0';
  if(receiptFlag!=='0'&&receiptFlag!=='1')throw Error('invalid PDF receipt flag');
  const pdfReceipt=pilot||receiptFlag==='1'?createPdfReceiptReader():undefined;
  const commercialFlag=process.env.MAIL_OAUTH_COMMERCIAL_PDF??'0';
  if(commercialFlag!=='0'&&commercialFlag!=='1'||commercialFlag==='1'&&(!prepare||pilot))throw Error('invalid commercial PDF mode');
  const commercialPdf=commercialFlag==='1'?createPdfCommercialIntakeClient():undefined;
  const captureFlag=process.env.MAIL_OAUTH_COMMERCIAL_CAPTURE??'0';
  if(captureFlag!=='0'&&captureFlag!=='1'||captureFlag==='1'&&(!prepare||pilot||commercialPdf))throw Error('invalid commercial capture mode');
  const commercialCapture=captureFlag==='1'?createPdfCommercialCaptureClient():undefined;
  const referenceOnly=process.env.MAIL_OAUTH_PDF_REFERENCE==='1'||!!pilot;
  const inner=makeStatusLab(policy,reads,ledger,prepare,referenceOnly,undefined,undefined,pilot,pdfReceipt,commercialPdf,commercialCapture,prepareReply),innerPort=await bind(inner,0);
  const trace=process.env.MAIL_OAUTH_AUDIT==='1'?makeOAuthLifecycleAudit(true):makeConnectionTrace(process.env.MAIL_OAUTH_TRACE==='1');
  let active=0;
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:16384},(req,res)=>{
    if(active>=24){reply(res,503,'busy');return;}
    active++;res.once('close',()=>active--);
    const observation=trace(req,res);
    void (async()=>{
      if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(c.origin).host){reply(res,403,'forbidden');return;}
      if(['authorization','host','origin','content-type','content-length','cookie','mcp-protocol-version','mcp-method','mcp-name'].some(k=>(req.headersDistinct[k]?.length??0)>1)){reply(res,400,'invalid_request');return;}
      observation.stage='route';
      const route=selectGatewayRoute(req.method??'',req.url??'',c);
      if(!route){reply(res,404,'not_found');return;}
      if(req.headers['transfer-encoding']!==undefined||Number(req.headers['content-length']??0)>65536){reply(res,413,'body_limit');return;}
      observation.stage='body';
      const data=await body(req);
      observation.inspect(data,c);
      if(req.method!=='POST'&&data.length){reply(res,400,'invalid_request');return;}
      if(route.target==='resource-metadata'||route.target==='as-metadata'){
        observation.stage='metadata';
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
        res.end(JSON.stringify(route.target==='resource-metadata'?policy.metadata():authorizationMetadata(c)));return;
      }
      if(route.kind==='token'||route.kind==='revoke'||route.kind==='login'){
        observation.stage='form';
        if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']??'')){reply(res,415,'invalid_request');return;}
        if(route.kind==='login'){
          if(req.headers.authorization!==undefined||(req.headers.origin!==undefined&&req.headers.origin!==c.origin)){reply(res,403,'forbidden');return;}
        }else if(!validGatewayForm(route.kind,data.toString('utf8'),req.headers.authorization,c)){reply(res,400,'invalid_request');return;}
      }
      const mcp=route.target==='mcp';
      observation.stage=mcp?'mcp-upstream':'issuer-upstream';
      const allowed=mcp?['accept','authorization','content-type','origin','mcp-protocol-version','mcp-method','mcp-name','mcp-session-id','last-event-id']:
        ['accept','accept-language','content-type','user-agent',...(route.kind==='auth'||route.kind==='login'?['cookie','origin','referer']:[]),
          ...(route.kind==='token'||route.kind==='revoke'?['authorization']:[])];
      const headers=copy(req.headers,allowed);
      headers.host=mcp?'127.0.0.1:'+innerPort:upstreamHost;
      if(req.method==='POST')headers['content-length']=String(data.length);
      const opts={method:req.method,path:route.path,headers};
      const response=(up:IncomingMessage)=>{
        observation.upstream=up.statusCode??0;
        if(up.headers.location&&!allowedIssuerRedirect(up.headers.location,c)){up.resume();reply(res,502,'unexpected_redirect');return;}
        const h=copy(up.headers,['content-type','content-length','content-encoding','location','www-authenticate','allow','content-security-policy','x-frame-options','x-content-type-options','referrer-policy','mcp-session-id','mcp-protocol-version','expires','etag','last-modified','cache-control',...(!mcp&&(route.kind==='auth'||route.kind==='login')?['set-cookie']:[])]);
        // Keycloak no-referrer makes browser form POSTs use Origin: null.
        // Preserve the strict origin guard and suppress referrers to external sites.
        if((route.kind==='auth'||route.kind==='login')&&/^text\/html(?:\s*;|$)/i.test(String(h['content-type']??'')))h['referrer-policy']='same-origin';
        if(route.kind!=='asset')h['cache-control']='no-store';
        if(!h['x-content-type-options'])h['x-content-type-options']='nosniff';
        res.writeHead(up.statusCode??502,h);let size=0;
        up.on('data',chunk=>{size+=chunk.length;if(size>4*1024*1024){up.destroy();res.destroy();}});
        up.on('error',()=>res.destroy());up.on('aborted',()=>res.destroy());up.pipe(res);
      };
      const r=mcp?httpRequest({hostname:'127.0.0.1',port:innerPort,...opts},response):httpsRequest({...tls,...opts},response);
      r.setTimeout(mcp&&(reads||prepare)?60000:15000,()=>r.destroy(Error('timeout')));
      r.on('error',()=>{if(!res.headersSent&&!res.destroyed)reply(res,502,'upstream_unavailable');else res.destroy();});
      res.once('close',()=>r.destroy());r.end(data);
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)reply(res,400,'invalid_request');else res.destroy();});
  });
  server.maxConnections=32;
  let actual:number;
  try{actual=await bind(server,port);}catch(e){await close(inner);throw e;}
  return {port:actual,close:async()=>{try{await close(server);}finally{await close(inner);}}};
}
async function main(){
  if(process.getuid?.()===0||process.argv.length!==4)throw Error('unprivileged private directory and CA required');
  const app=await startMailGateway(process.argv[2],process.argv[3]);
  console.log('MAIL_GATEWAY_LOOPBACK_READY: 127.0.0.1:'+app.port+'; sending disabled');
  let stopping=false;const stop=()=>{if(stopping)return;stopping=true;void app.close().catch(()=>{process.exitCode=1;});};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error('MAIL_GATEWAY_START_FAILED');process.exitCode=1;});
