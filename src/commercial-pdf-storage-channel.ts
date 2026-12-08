// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private full-duplex commercial storage channel. No public registration.
// A trusted local operator must provision the peer-authenticated broker.
import {createConnection} from 'node:net';
import {lstatSync} from 'node:fs';
import type {CommercialStorageRequest} from './commercial-pdf-worker.ts';
export const COMMERCIAL_PDF_SOCKET='/run/mail-pdf-storage/worker.sock';
const deny=()=>Error('Commercial PDF storage unavailable; reconcile before retry.');
const REQUEST=16384,RECEIPT=4096;
// Internal transport; path is trusted local configuration, never MCP input.
// Keep the write side open: half-close means cancellation to the broker.
export async function exchangeCommercialStorage(path:string,input:CommercialStorageRequest,active:()=>boolean,clock=Date.now){
  const deadline=Math.min(input.payload.deadline,clock()+12000);
  const check=()=>active()&&clock()<deadline;
  if(!check())throw deny();
  const data=Buffer.from(JSON.stringify(input));
  if(!data.length||data.length>REQUEST){data.fill(0);throw deny();}
  const frame=Buffer.alloc(4+data.length);frame.writeUInt32BE(data.length);data.copy(frame,4);data.fill(0);
  return new Promise<unknown>((resolve,reject)=>{
    const conn=createConnection({path,allowHalfOpen:true});
    const chunks:Buffer[]=[];let total=0,done=false;
    const finish=()=>{done=true;clearInterval(watch);clearTimeout(timer);conn.destroy();frame.fill(0);for(const b of chunks)b.fill(0);};
    const fail=()=>{if(!done){finish();reject(deny());}};
    const timer=setTimeout(fail,Math.max(0,deadline-clock()));
    const watch=setInterval(()=>{try{if(!check())fail();}catch{fail();}},25);
    conn.on('error',fail);conn.on('close',fail);
    conn.on('connect',()=>{try{if(!check())fail();else conn.write(frame);}catch{fail();}});
    conn.on('data',part=>{if(done)return;total+=part.length;if(total>RECEIPT+4){fail();return;}chunks.push(part);});
    conn.on('end',()=>{
      if(done)return;
      let raw:Buffer|undefined;
      try{
        if(!check()||total<5)throw deny();
        raw=Buffer.concat(chunks,total);
        if(raw.readUInt32BE(0)!==total-4)throw deny();
        const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(4)));
        if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||value.ok!==true||!Object.hasOwn(value,'result'))throw deny();
        finish();resolve(value.result);
      }catch{fail();}finally{raw?.fill(0);}
    });
  });
}
// Production-path client is fail closed unless a root-owned Unix socket and
// protected parent directory are provisioned. No service is enabled here.
export async function dispatchCommercialStorageUnix(input:CommercialStorageRequest,active:()=>boolean){
  const parent=lstatSync('/run/mail-pdf-storage'),meta=lstatSync(COMMERCIAL_PDF_SOCKET);
  if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o7777)!==0o755||
    !meta.isSocket()||meta.uid!==0||(meta.mode&0o7777)!==0o660||
    !process.getuid?.()||!process.getgroups?.().includes(meta.gid))throw deny();
  return exchangeCommercialStorage(COMMERCIAL_PDF_SOCKET,input,active);
}
