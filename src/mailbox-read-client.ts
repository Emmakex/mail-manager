// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed Unix socket client; no credentials, arbitrary hosts or network fallback.
import {request} from 'node:http';
import {READ_SOCKET,READ_MAX_RESPONSE} from './mailbox-read-broker.ts';
import type {MailboxReads} from './mailbox-read-tools.ts';
export function createMailboxReadClient(socketPath=READ_SOCKET):MailboxReads{
  async function invoke(path:string,input:unknown):Promise<unknown>{
    const data=JSON.stringify(input);
    return new Promise((ok,fail)=>{
      const r=request({socketPath,path,method:'POST',agent:false,headers:{host:'mailbox-read.local','content-type':'application/json','content-length':Buffer.byteLength(data)}},res=>{
        if(res.statusCode!==200){res.resume();fail(Error('read unavailable'));return;}
        const parts:Buffer[]=[];let size=0;
        res.on('data',part=>{const b=Buffer.from(part);size+=b.length;if(size>READ_MAX_RESPONSE){res.destroy(Error('response limit'));return;}parts.push(b);});
        res.on('error',fail);res.on('aborted',()=>fail(Error('read unavailable')));
        res.on('end',()=>{try{ok(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{fail(Error('invalid response'));}});
      });
      const timeout=setTimeout(()=>r.destroy(Error('read timeout')),55000);
      r.on('close',()=>clearTimeout(timeout));r.on('error',fail);r.end(data);
    });
  }
  return {groups:input=>invoke('/groups',input),list:input=>invoke('/list',input),read:input=>invoke('/read',input)};
}
