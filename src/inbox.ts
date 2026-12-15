// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { ImapFlow } from 'imapflow';
import type { Mailbox } from './config.ts';

export const MAX_MESSAGES=20;
export const MAX_TEXT_BYTES=32768;
export type MimeNode={type?:string;part?:string;disposition?:string;parameters?:Record<string,string>;dispositionParameters?:Record<string,string>;childNodes?:MimeNode[]};
export function plainPart(node:MimeNode|undefined,depth=0):string|undefined {
  if(!node||depth>12)return;
  const type=node.type?.toLowerCase();
  if(node.disposition?.toLowerCase()==='attachment'||node.parameters?.name||node.dispositionParameters?.filename)return;
  if(type==='text/plain') {
    const part=node.part??(depth===0?'1':'');
    return /^\d+(?:\.\d+)*$/.test(part)?part:undefined;
  }
  if(!type?.startsWith('multipart/'))return;
  for(const child of (node.childNodes??[]).slice(0,32)){
    const part=plainPart(child,depth+1);
    if(part)return part;
  }
}
export function sequenceRange(exists:number,limit:number):string|undefined {
  if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_MESSAGES)throw Error('Invalid message limit');
  if(!Number.isSafeInteger(exists)||exists<0)throw Error('Invalid inbox size');
  return exists===0?undefined:`${Math.max(1,exists-limit+1)}:${exists}`;
}
export function checkUidValidity(actual:bigint,expected:string){
  if(actual.toString()!==expected)throw Error('Mailbox identity changed; list messages again');
}
const clean=(value:unknown,max:number)=>typeof value==='string'?value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').slice(0,max):'';
const tls={rejectUnauthorized:true,minVersion:'TLSv1.2' as const};
async function withInbox<T>(mailbox:Mailbox,password:string,fn:(client:ImapFlow,exists:number,validity:bigint)=>Promise<T>):Promise<T>{
  const client=new ImapFlow({host:mailbox.imapHost,port:mailbox.imapPort,secure:true,
    auth:{user:mailbox.address,pass:password},tls,logger:false,disableAutoIdle:true,
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
  client.on('error',()=>{});
  const timer=setTimeout(()=>client.close(),45000);
  try{
    await client.connect();
    const box=await client.mailboxOpen('INBOX',{readOnly:true});
    return await fn(client,box.exists,box.uidValidity);
  }finally{clearTimeout(timer);client.close();}
}
export async function listMessages(mailbox:Mailbox,password:string,limit:number){
  return withInbox(mailbox,password,async(client,exists,validity)=>{
    const range=sequenceRange(exists,limit);
    const messages=[];
    if(range){
      for await(const item of client.fetch(range,{uid:true,envelope:true,internalDate:true})){
        messages.push({uid:item.uid,subject:clean(item.envelope?.subject,500),
          from:(item.envelope?.from??[]).slice(0,5).map(a=>clean(a.address,320)),
          messageId:clean(item.envelope?.messageId,500),
          inReplyTo:clean(item.envelope?.inReplyTo,500),
          received:item.internalDate instanceof Date?item.internalDate.toISOString():clean(item.internalDate,80)});
        if(messages.length>=limit)break;
      }
    }
    return {folder:'INBOX',uidValidity:validity.toString(),messages:messages.sort((a,b)=>b.uid-a.uid),untrustedContent:true};
  });
}
export async function readMessage(mailbox:Mailbox,password:string,uid:number,expectedValidity:string){
  return withInbox(mailbox,password,async(client,_exists,validity)=>{
    checkUidValidity(validity,expectedValidity);
    const item=await client.fetchOne(uid,{uid:true,envelope:true,bodyStructure:true},{uid:true});
    if(!item||item.uid!==uid)return {found:false};
    const part=plainPart(item.bodyStructure);
    const metadata={found:true,folder:'INBOX',uidValidity:validity.toString(),uid,
      subject:clean(item.envelope?.subject,500),from:(item.envelope?.from??[]).slice(0,5).map(a=>clean(a.address,320)),
      messageId:clean(item.envelope?.messageId,500),inReplyTo:clean(item.envelope?.inReplyTo,500),untrustedContent:true};
    if(!part)return {...metadata,text:null,reason:'No supported inline text/plain body'};
    const {content}=await client.download(uid,part,{uid:true,maxBytes:MAX_TEXT_BYTES});
    if(!content)return {...metadata,text:null,reason:'Body unavailable'};
    const chunks:Buffer[]=[];let count=0;
    for await(const chunk of content){
      const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      const slice=buffer.subarray(0,Math.max(0,MAX_TEXT_BYTES-count));
      chunks.push(slice);count+=slice.length;
      if(count>=MAX_TEXT_BYTES){content.destroy();break;}
    }
    return {...metadata,text:clean(Buffer.concat(chunks).toString('utf8'),MAX_TEXT_BYTES),possiblyTruncated:count>=MAX_TEXT_BYTES};
  });
}

// Dedicated reply preparation read: exact raw envelope (not sanitized,
// truncated or substituted); never uses Reply-To or marks a message seen.
export async function readReplyEnvelope(mailbox:Mailbox,password:string,uid:number,expectedValidity:string){
  return withInbox(mailbox,password,async(client,_exists,validity)=>{
    checkUidValidity(validity,expectedValidity);
    const item=await client.fetchOne(uid,{uid:true,envelope:true},{uid:true});
    if(!item||item.uid!==uid||!item.envelope)throw Error('Reply source unavailable');
    const e=item.envelope;
    return {uid,uidValidity:validity.toString(),subject:e.subject,from:(e.from??[]).map(a=>a.address),
      messageId:e.messageId,inReplyTo:e.inReplyTo};
  });
}
