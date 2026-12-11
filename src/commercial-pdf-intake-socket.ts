// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// One-shot pilot intake channel; installed only by explicit operator configuration.
// DAC identity provisioned by trusted harness; no caller-supplied path or credentials.
import {createServer,createConnection,type Socket} from 'node:net';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import {commercialPdfOfferInput as input,commercialPdfOfferReceipt as receipt,type CommercialPdfIntake,type CommercialPdfOfferReceipt} from './commercial-pdf-intake-tool.ts';
import {commercialPdfCaptureReceipt,type CommercialPdfCaptureReceipt} from './commercial-pdf-captured-flow.ts';
import type {CommercialPdfCaptureIntake} from './commercial-pdf-capture-tool.ts';
export const COMMERCIAL_INTAKE_SOCKET='/run/mail-pdf-storage/gateway.sock';
export const COMMERCIAL_OWNER_SOCKET='/run/mail-pdf-storage/owner/intake.sock';
const LIMIT=16384,RECEIPT=4096;
const deny=()=>Error('Commercial PDF intake unavailable; do not retry.');


function encode(value:unknown,limit:number){
  const body=Buffer.from(JSON.stringify(value));
  if(!body.length||body.length>limit)throw deny();
  const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
  return Buffer.concat([header,body]);
}
function decode(raw:Buffer,limit:number){
  if(raw.length<5||raw.length>limit+4||raw.readUInt32BE(0)!==raw.length-4)throw deny();
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(4)));
}
// Internal 0600 socket inside owner-only 0700 directory. External relay enforces SO_PEERCRED.
function makeIntakeSocket<T>(offer:(raw:unknown)=>T|Promise<T>,schema:z.ZodType<T>){
  const sockets=new Set<Socket>();let busy=false;
  const server=createServer({allowHalfOpen:true},conn=>{
    if(busy||sockets.size>=4){conn.destroy();return;}
    busy=true;sockets.add(conn);
    const chunks:Buffer[]=[];let total=0,ended=false;
    const timer=setTimeout(()=>conn.destroy(),3000);
    conn.on('error',()=>{});
    conn.on('close',()=>{clearTimeout(timer);sockets.delete(conn);busy=false;for(const b of chunks)b.fill(0);});
    conn.on('data',part=>{
      if(ended){conn.destroy();return;}
      total+=part.length;if(total>LIMIT+4){conn.destroy();return;}chunks.push(part);
    });
    conn.on('end',()=>{
      ended=true;
      void(async()=>{
        let bytes:Buffer|undefined;
        try{
          bytes=Buffer.concat(chunks,total);
          const request=input.parse(decode(bytes,LIMIT));
          if(conn.destroyed)throw deny();
          const result=schema.parse(await offer(request));
          if(!conn.destroyed)conn.end(encode({ok:true,result},RECEIPT));
        }catch{if(!conn.destroyed)conn.end(encode({ok:false,error:'Commercial PDF intake unavailable; do not retry.'},RECEIPT));}
        finally{bytes?.fill(0);}
      })();
    });
  });
  return {server,close:()=>{for(const socket of sockets)socket.destroy();server.close();}};
}
function createIntakeClient<T extends {expiresAt:number}>(schema:z.ZodType<T>):{offer:(raw:unknown)=>Promise<T>}{
  const envelope=z.strictObject({ok:z.literal(true),result:schema});
  return {async offer(raw){
    try{
      const path=COMMERCIAL_INTAKE_SOCKET,meta=lstatSync(path),parent=lstatSync('/run/mail-pdf-storage');
      if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o777)!==0o755||!meta.isSocket()||meta.uid!==0||(meta.mode&0o777)!==0o660||!process.getgroups?.().includes(meta.gid))throw deny();
      const request=encode(input.parse(raw),LIMIT);
      return await new Promise<T>((resolve,reject)=>{
        const conn=createConnection({path,allowHalfOpen:true});
        const chunks:Buffer[]=[];let size=0,done=false;
        const finish=()=>{done=true;clearTimeout(timer);conn.destroy();request.fill(0);for(const b of chunks)b.fill(0);};
        const fail=()=>{if(!done){finish();reject(deny());}};
        const timer=setTimeout(fail,4000);
        conn.on('error',fail);conn.on('close',fail);
        conn.on('connect',()=>conn.end(request));
        conn.on('data',part=>{if(done)return;size+=part.length;if(size>RECEIPT+4){fail();return;}chunks.push(part);});
        conn.on('end',()=>{
          if(done)return;
          try{
            const r=envelope.parse(decode(Buffer.concat(chunks,size),RECEIPT)).result;
            if(r.expiresAt<=Date.now())throw deny();
            finish();resolve(r);
          }catch{fail();}
        });
      });
    }catch{throw deny();}
  }};
}

export function makePdfCommercialIntakeSocket(intake:CommercialPdfIntake){return makeIntakeSocket(raw=>intake.offer(raw),receipt);}
export function createPdfCommercialIntakeClient():{offer:(raw:unknown)=>Promise<CommercialPdfOfferReceipt>}{return createIntakeClient(receipt);}
export function makePdfCommercialCaptureSocket(intake:CommercialPdfCaptureIntake){return makeIntakeSocket(raw=>intake.capture(raw),commercialPdfCaptureReceipt);}
export function createPdfCommercialCaptureClient():{capture:(raw:unknown)=>Promise<CommercialPdfCaptureReceipt>}{const client=createIntakeClient(commercialPdfCaptureReceipt);return {capture:raw=>client.offer(raw)};}
