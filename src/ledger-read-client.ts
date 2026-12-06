// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {request} from 'node:http';
import {LEDGER_SOCKET,LEDGER_LIMIT} from './ledger-read-transport.ts';
import type {LedgerReads} from './ledger-read-tools.ts';
export function createLedgerReadClient(socketPath=LEDGER_SOCKET):LedgerReads{
  function invoke(path:string,input:unknown):Promise<unknown>{
    const data=JSON.stringify(input);
    return new Promise((ok,fail)=>{
      const r=request({socketPath,path,method:'POST',agent:false,headers:{host:'ledger-read.local','content-type':'application/json','content-length':Buffer.byteLength(data)}},res=>{
        if(res.statusCode!==200){res.resume();fail(Error('ledger unavailable'));return;}
        const parts:Buffer[]=[];let size=0;
        res.on('data',part=>{const b=Buffer.from(part);size+=b.length;if(size>LEDGER_LIMIT){res.destroy(Error('response limit'));return;}parts.push(b);});
        res.on('error',fail);res.on('aborted',()=>fail(Error('ledger unavailable')));
        res.on('end',()=>{try{ok(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{fail(Error('invalid response'));}});
      });
      const timeout=setTimeout(()=>r.destroy(Error('ledger timeout')),10000);
      r.on('close',()=>clearTimeout(timeout));r.on('error',fail);r.end(data);
    });
  }
  return {contact:input=>invoke('/contact',input),receipt:input=>invoke('/receipt',input)};
}
