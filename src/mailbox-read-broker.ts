// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private systemd Unix socket. Never bind a TCP port.
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {groupsSchema,listSchema,readSchema,type MailboxReads} from './mailbox-read-tools.ts';
export const READ_SOCKET='/run/mail-manager-read.sock';
export const READ_MAX_RESPONSE=262144;
export function makeMailboxReadBroker(reads:MailboxReads){
  let active=false;
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:4096},(req,res)=>{
    const send=(status:number,value:unknown)=>{const body=JSON.stringify(value);res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','content-length':Buffer.byteLength(body)});res.end(body);};
    void (async()=>{
      if(req.method!=='POST'||req.headers.host!=='mailbox-read.local'||req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined||req.headers['transfer-encoding']!==undefined)return send(403,{error:'forbidden'});
      if(req.headers['content-type']!=='application/json')return send(415,{error:'invalid_content'});
      const length=req.headers['content-length'];
      if(typeof length!=='string'||!/^\d+$/.test(length)||Number(length)>4096)return send(413,{error:'body_limit'});
      if(!['/groups','/list','/read'].includes(req.url??''))return send(404,{error:'not_found'});
      if(active)return send(503,{error:'busy'});
      active=true;
      try{
        const parts:Buffer[]=[];let size=0;
        for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>4096)throw Error('limit');parts.push(b);}
        let input:unknown;
        try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return send(400,{error:'invalid_input'});}
        let result:unknown;
        if(req.url==='/groups'){const p=groupsSchema.safeParse(input);if(!p.success)return send(400,{error:'invalid_input'});result=await reads.groups(p.data);}
        else if(req.url==='/list'){const p=listSchema.safeParse(input);if(!p.success)return send(400,{error:'invalid_input'});result=await reads.list(p.data);}
        else{const p=readSchema.safeParse(input);if(!p.success)return send(400,{error:'invalid_input'});result=await reads.read(p.data);}
        const body=JSON.stringify(result);
        if(typeof body!=='string'||Buffer.byteLength(body)>READ_MAX_RESPONSE)return send(502,{error:'response_limit'});
        send(200,result);
      }catch{if(!res.headersSent&&!res.destroyed)send(502,{error:'read_unavailable'});}
      finally{active=false;}
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)send(500,{error:'unavailable'});});
  });
  server.maxConnections=8;server.keepAliveTimeout=1000;
  return server;
}
