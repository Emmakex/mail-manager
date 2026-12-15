// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Owner-only draft reader; deliberately not part of the existing OAuth ledger socket.
import {createServer,request} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import {persistedDraftPayloadSchema,digest,type Draft} from './outbox.ts';
import {readReviewableDraft,type OwnerDraftReader} from './owner-review-plans.ts';
export const OWNER_DRAFT_SOCKET='/run/mail-owner-draft.sock';
const LIMIT=131072,HOST='owner-draft.local';
const draftResponse=persistedDraftPayloadSchema.extend({id:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),createdAt:z.number().int().nonnegative()}).strict();
export function parseOwnerDraft(raw:unknown,id:string):Draft{
  const {id:actual,digest:hash,createdAt,...payload}=draftResponse.parse(raw);
  if(actual!==id||digest(payload)!==hash)throw Error('Draft unavailable');
  return {...payload,id:actual,digest:hash,createdAt};
}
export function localOwnerDraftReader(path:string):OwnerDraftReader{
  return async id=>{
    const info=lstatSync(path);
    if(!info.isFile()||info.uid!==process.getuid?.()||(info.mode&0o077)!==0)throw Error('Unsafe ledger');
    for(const suffix of ['-wal','-shm']){
      const side=lstatSync(path+suffix);
      if(!side.isFile()||side.uid!==info.uid||(side.mode&0o077)!==0)throw Error('Unsafe ledger sidecar');
    }
    const db=new DatabaseSync(path,{readOnly:true,allowExtension:false});
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
      return parseOwnerDraft(readReviewableDraft(db,id),id);
    }finally{db.close();}
  };
}
export function makeOwnerDraftServer(read:OwnerDraftReader){
  let active=false;
  const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:4096},(req,res)=>{
    const send=(status:number,value:unknown)=>{
      const data=JSON.stringify(value);
      if(Buffer.byteLength(data)>LIMIT){res.writeHead(502);res.end();return;}
      res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','content-length':Buffer.byteLength(data)});res.end(data);
    };
    void(async()=>{
      // Access control is the separate root-owned 0660 systemd socket,
      // with only the dedicated owner service group admitted.
      if(req.method!=='POST'||req.url!=='/draft'||req.headers.host!==HOST||req.headers['content-type']!=='application/json'||
         ['origin','cookie','authorization','transfer-encoding'].some(k=>req.headers[k]!==undefined))return send(403,{error:'denied'});
      if(['host','content-type','content-length'].some(k=>(req.headersDistinct[k]?.length??0)>1))return send(400,{error:'denied'});
      const n=req.headers['content-length'];
      if(typeof n!=='string'||!/^\d+$/.test(n)||Number(n)<1||Number(n)>256)return send(400,{error:'denied'});
      if(active)return send(503,{error:'unavailable'});
      active=true;
      try{
        const chunks:Buffer[]=[];let total=0;
        for await(const part of req){const b=Buffer.from(part);total+=b.length;if(total>256)throw Error('limit');chunks.push(b);}
        const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
        const input=z.strictObject({id:z.uuid()}).parse(JSON.parse(raw));
        if(total!==Number(n)||JSON.stringify(input)!==raw)throw Error('invalid request');
        send(200,parseOwnerDraft(await read(input.id),input.id));
      }catch{if(!res.headersSent&&!res.destroyed)send(404,{error:'unavailable'});}
      finally{active=false;}
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)send(500,{error:'unavailable'});});
  });
  server.maxConnections=4;server.keepAliveTimeout=1000;
  return server;
}
export function createOwnerDraftClient(socketPath=OWNER_DRAFT_SOCKET):OwnerDraftReader{
  return async id=>{
    const data=JSON.stringify({id:z.uuid().parse(id)});
    return await new Promise((resolve,reject)=>{
      const req=request({socketPath,path:'/draft',method:'POST',agent:false,headers:{host:HOST,'content-type':'application/json','content-length':Buffer.byteLength(data)}},res=>{
        if(res.statusCode!==200){res.resume();reject(Error('Draft unavailable'));return;}
        const parts:Buffer[]=[];let size=0;
        res.on('data',v=>{const b=Buffer.from(v);size+=b.length;if(size>LIMIT){res.destroy(Error('limit'));return;}parts.push(b);});
        res.on('error',reject);res.on('aborted',()=>reject(Error('Draft unavailable')));
        res.on('end',()=>{try{resolve(parseOwnerDraft(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))),id));}catch{reject(Error('Draft unavailable'));}});
      });
      const timeout=setTimeout(()=>req.destroy(Error('Draft unavailable')),5000);
      req.on('close',()=>clearTimeout(timeout));req.on('error',reject);req.end(data);
    });
  };
}
