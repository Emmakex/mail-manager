// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline candidate: no default trusted host; no logging, persistence or SMTP.
import {Resolver} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP,BlockList} from 'node:net';
import {checkServerIdentity} from 'node:tls';
import {sha256} from './reviewed-send.ts';
import {collectPdfReply,type PdfReplyProgress} from './pdf-reply-collector.ts';
export {collectPdfReply} from './pdf-reply-collector.ts';
const blocked=new BlockList();
for(const [ip,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]] as const)blocked.addSubnet(ip,prefix,'ipv4');
const dnsName=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const denied=()=>Error('PDF reference or download rejected');
export function publicPdfIpv4(address:string){return isIP(address)===4&&!blocked.check(address,'ipv4');}
export function parsePdfReferenceUrl(raw:string){
  if(typeof raw!=='string'||raw.length>8192||/[\x00-\x20\x7f\\#]/.test(raw)||!raw.startsWith('https://'))throw denied();
  const u=new URL(raw);
  if(u.href!==raw||u.protocol!=='https:'||u.port||u.username||u.password||!dnsName.test(u.hostname))throw denied();
  return u;
}
export function reviewedPdfTarget(raw:string,host:string){
  if(!dnsName.test(host))throw denied();
  const u=parsePdfReferenceUrl(raw);
  if(u.hostname!==host)throw denied();
  return u;
}
export type PdfDownloadProgress=PdfReplyProgress|'download-target'|'download-address'|'download-connect'|'download-digest';
export type PdfDownloadPermit=Readonly<{host:string;expiresAt:number}>;
export function activePdfPermit(raw:unknown,now=Date.now()):PdfDownloadPermit{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw denied();
  const p=raw as Record<string,unknown>;
  if(Object.keys(p).length!==2||typeof p.host!=='string'||!dnsName.test(p.host)||
    typeof p.expiresAt!=='number'||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=now||p.expiresAt-now>900000)throw denied();
  return {host:p.host,expiresAt:p.expiresAt};
}
// Candidate only; legacy entry point is not an authorization boundary.
// Dependency injection is for trusted offline tests, never caller-controlled MCP inputs.
type Reply=Parameters<typeof collectPdfReply>[0];
export type PdfPinnedTarget=Readonly<{address:string;host:string;path:string}>;
export type PdfTransport=Readonly<{
  resolve4:(host:string,signal:AbortSignal)=>Promise<string[]>;
  open:(target:PdfPinnedTarget,signal:AbortSignal)=>Promise<Readonly<{reply:Reply;close:()=>void}>>;
}>;
function nodeTransport():PdfTransport{
  return {
    async resolve4(host,signal){
      const resolver=new Resolver({timeout:2000,tries:1});
      const cancel=()=>resolver.cancel();
      if(signal.aborted)throw denied();
      signal.addEventListener('abort',cancel,{once:true});
      try{return await resolver.resolve4(host);}
      finally{signal.removeEventListener('abort',cancel);resolver.cancel();}
    },
    open(target,signal){
      return new Promise((resolve,reject)=>{
        if(signal.aborted){reject(denied());return;}
        const req=request({hostname:target.address,port:443,servername:target.host,
          checkServerIdentity:(_host,cert)=>checkServerIdentity(target.host,cert),rejectUnauthorized:true,
          method:'GET',path:target.path,agent:false,signal,maxHeaderSize:16384,
          headers:{host:target.host,accept:'application/pdf','accept-encoding':'identity'}},res=>{
          for(const name of ['content-type','content-length','content-encoding','content-range']){
            if(res.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length>1){res.destroy();reject(denied());return;}
          }
          // Retain an error listener even if cancellation arrives before collection.
          res.on('error',()=>{});
          resolve({reply:{status:res.statusCode??0,headers:res.headers,body:res},close:()=>{res.destroy();req.destroy();}});
        });
        req.on('error',()=>reject(denied()));req.setTimeout(4000,()=>req.destroy());req.end();
      });
    }
  };
}
// Transport-level controls, not proof of authorization or provider provenance.
// An authorized consumer must supply the revocation signal and independent digest.
export async function retrievePdfWithTransport(raw:string,permit:PdfDownloadPermit,declaredMime:string|undefined,transport:PdfTransport,external?:AbortSignal,expectedSha256?:string,clock:()=>number=Date.now,progress:(phase:PdfDownloadProgress)=>void=()=>{}){
  progress('download-target');
  const p=activePdfPermit(permit,clock()),u=reviewedPdfTarget(raw,p.host);
  if(declaredMime!==undefined&&declaredMime!=='application/pdf')throw denied();
  if(expectedSha256!==undefined&&!/^[a-f0-9]{64}$/.test(expectedSha256))throw denied();
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  if(external?.aborted)throw denied();
  external?.addEventListener('abort',cancel,{once:true});
  const started=clock(),limit=Math.min(12000,p.expiresAt-started);
  let last=started;
  const check=()=>{
    const now=clock();
    if(!Number.isSafeInteger(now)||now<0||controller.signal.aborted||now<last||now>=p.expiresAt||now-started>=limit){cancel();throw denied();}
    last=now;
  };
  const timer=setTimeout(cancel,Math.max(0,limit));
  let close:(()=>void)|undefined,bytes:Buffer|undefined,success=false;
  try{
    check();
    progress('download-address');
    const addresses=await transport.resolve4(u.hostname,controller.signal);
    check();
    if(!Array.isArray(addresses)||!addresses.length||addresses.length>32||addresses.some(a=>!publicPdfIpv4(a)))throw denied();
    progress('download-connect');
    const opened=await transport.open(Object.freeze({address:addresses[0],host:u.hostname,path:u.pathname+u.search}),controller.signal);
    close=opened.close;check();
    bytes=await collectPdfReply(opened.reply,check,progress);
    progress('download-digest');
    check();
    const hash=sha256(bytes);
    if(expectedSha256!==undefined&&hash!==expectedSha256)throw denied();
    success=true;
    return {bytes,size:bytes.length,sha256:hash,mime:'application/pdf' as const};
  }catch{throw denied();}
  finally{
    clearTimeout(timer);external?.removeEventListener('abort',cancel);
    cancel();try{close?.();}catch{/* cleanup best effort */}
    if(!success)bytes?.fill(0);
  }
}
// Legacy compatibility only. Do not deploy the host-only worker for a live pilot.
export async function retrieveChatGPTPdf(raw:string,permit:PdfDownloadPermit,declaredMime?:string,signal?:AbortSignal,expectedSha256?:string){
  return retrievePdfWithTransport(raw,permit,declaredMime,nodeTransport(),signal,expectedSha256);
}

// One-shot pilot uses an independently reviewed public IPv4 address, not runtime DNS.
// TLS still verifies the exact original hostname; the unit must restrict IP egress.
export async function retrieveChatGPTPdfPinned(raw:string,permit:PdfDownloadPermit,address:string,expectedSha256:string,signal?:AbortSignal,progress?:(phase:PdfDownloadProgress)=>void){
  if(!publicPdfIpv4(address)||!/^[a-f0-9]{64}$/.test(expectedSha256))throw denied();
  const transport=nodeTransport();
  return retrievePdfWithTransport(raw,permit,'application/pdf',{resolve4:async()=>[address],open:transport.open},signal,expectedSha256,Date.now,progress);
}
