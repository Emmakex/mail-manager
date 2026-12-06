// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {createServer} from 'node:http';
import {ledgerContactSchema,ledgerReceiptSchema,type LedgerReads} from './ledger-read-tools.ts';
import {LEDGER_LIMIT} from './ledger-read-transport.ts';
export function makeLedgerReadBroker(ledger:LedgerReads){
  let active=false;
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:4096},(req,res)=>{
    const send=(status:number,value:unknown)=>{const body=JSON.stringify(value);res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','content-length':Buffer.byteLength(body)});res.end(body);};
    void(async()=>{
      if(req.method!=='POST'||req.headers.host!=='ledger-read.local'||req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined||req.headers['transfer-encoding']!==undefined)return send(403,{error:'forbidden'});
      if(['host','content-type','content-length'].some(k=>(req.headersDistinct[k]?.length??0)>1))return send(400,{error:'invalid_input'});
      if(req.headers['content-type']!=='application/json')return send(415,{error:'invalid_content'});
      const n=req.headers['content-length'];
      if(typeof n!=='string'||!/^\d+$/.test(n)||Number(n)>LEDGER_LIMIT)return send(413,{error:'body_limit'});
      if(!['/contact','/receipt'].includes(req.url??''))return send(404,{error:'not_found'});
      if(active)return send(503,{error:'busy'});
      active=true;
      try{
        const parts:Buffer[]=[];let size=0;
        for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>LEDGER_LIMIT)throw Error('limit');parts.push(b);}
        let input:unknown;
        try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return send(400,{error:'invalid_input'});}
        let result:unknown;
        if(req.url==='/contact'){const p=ledgerContactSchema.safeParse(input);if(!p.success)return send(400,{error:'invalid_input'});result=await ledger.contact(p.data);}
        else{const p=ledgerReceiptSchema.safeParse(input);if(!p.success)return send(400,{error:'invalid_input'});result=await ledger.receipt(p.data);}
        const body=JSON.stringify(result);
        if(typeof body!=='string'||Buffer.byteLength(body)>LEDGER_LIMIT)return send(502,{error:'response_limit'});
        send(200,result);
      }catch{if(!res.headersSent&&!res.destroyed)send(502,{error:'ledger_unavailable'});}
      finally{active=false;}
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)send(500,{error:'unavailable'});});
  });
  server.maxConnections=8;server.keepAliveTimeout=1000;
  return server;
}
