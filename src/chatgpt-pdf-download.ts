// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline candidate: no default trusted host; no logging, persistence or SMTP.
import {Resolver} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP,BlockList} from 'node:net';
import {checkServerIdentity} from 'node:tls';
import {MAX_PDF,sha256} from './reviewed-send.ts';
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
type Reply=Readonly<{status:number;headers:Record<string,string|string[]|undefined>;body:AsyncIterable<Uint8Array>}>;
export async function collectPdfReply(r:Reply):Promise<Buffer>{
  const h=r.headers,length=h['content-length'];
  if(r.status!==200||h['content-type']!=='application/pdf'||h['content-range']!==undefined||
      (h['content-encoding']!==undefined&&h['content-encoding']!=='identity')||
      (length!==undefined&&(typeof length!=='string'||!/^[1-9]\d{0,7}$/.test(length)||Number(length)>MAX_PDF)))throw denied();
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of r.body){
    if(!(chunk instanceof Uint8Array))throw denied();
    size+=chunk.byteLength;if(size>MAX_PDF)throw denied();
    if(chunk.byteLength)chunks.push(Buffer.from(chunk));
  }
  if(size<5||(length!==undefined&&size!==Number(length)))throw denied();
  const bytes=Buffer.concat(chunks,size);
  // Format signature and a final EOF marker are basic sanity checks only,
  // not structural PDF validation, malware screening or provenance.
  if(bytes.subarray(0,5).toString('ascii')!=='%PDF-'||
     !/%%EOF[\x09\x0a\x0c\x0d\x20]*$/.test(bytes.subarray(-1024).toString('latin1')))throw denied();
  return bytes;
}
export type PdfDownloadPermit=Readonly<{host:string;expiresAt:number}>;
export function activePdfPermit(raw:unknown,now=Date.now()):PdfDownloadPermit{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw denied();
  const p=raw as Record<string,unknown>;
  if(Object.keys(p).length!==2||typeof p.host!=='string'||!dnsName.test(p.host)||
    typeof p.expiresAt!=='number'||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=now||p.expiresAt-now>900000)throw denied();
  return {host:p.host,expiresAt:p.expiresAt};
}
// Candidate only: deploy in a separate restricted worker, not OAuth gateway.
// IPv4, exact reviewed host, pin numeric destination with original TLS SNI.
export async function retrieveChatGPTPdf(raw:string,permit:PdfDownloadPermit,declaredMime?:string){
  const p=activePdfPermit(permit),u=reviewedPdfTarget(raw,p.host);
  if(declaredMime!==undefined&&declaredMime!=='application/pdf')throw denied();
  const resolver=new Resolver({timeout:2000,tries:1});
  const controller=new AbortController();
  const timer=setTimeout(()=>{controller.abort();resolver.cancel();},Math.min(12000,p.expiresAt-Date.now()));
  try{
    const addresses=await resolver.resolve4(u.hostname);
    if(controller.signal.aborted||Date.now()>=p.expiresAt||!addresses.length||addresses.length>32||addresses.some(a=>!publicPdfIpv4(a)))throw denied();
    const bytes=await new Promise<Buffer>((resolve,reject)=>{
      const req=request({hostname:addresses[0],port:443,servername:u.hostname,
        checkServerIdentity:(_host,cert)=>checkServerIdentity(u.hostname,cert),rejectUnauthorized:true,
        method:'GET',path:u.pathname+u.search,agent:false,signal:controller.signal,maxHeaderSize:16384,
        headers:{host:u.hostname,accept:'application/pdf','accept-encoding':'identity'}},res=>{
        for(const name of ['content-type','content-length','content-encoding','content-range']){
          if(res.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length>1){res.destroy();reject(denied());return;}
        }
        void collectPdfReply({status:res.statusCode??0,headers:res.headers,body:res}).then(resolve,()=>{res.destroy();reject(denied());});
      });
      req.on('error',()=>reject(denied()));req.setTimeout(4000,()=>req.destroy());req.end();
    });
    if(controller.signal.aborted||Date.now()>=p.expiresAt)throw denied();
    return {bytes,size:bytes.length,sha256:sha256(bytes),mime:'application/pdf' as const};
  }catch{throw denied();}
  finally{clearTimeout(timer);resolver.cancel();}
}
