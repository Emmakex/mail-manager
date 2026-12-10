// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed owner-to-root Unix channel. No public endpoint, fallback or retries.
import {createConnection} from 'node:net';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import type {authorizeOwnerPdfDestination} from './commercial-pdf-owner-destination.ts';
export const PERMANENT_PDF_SOCKET='/run/mail-pdf-storage/provision.sock';
const LIMIT=4096,hex=z.string().regex(/^[a-f0-9]{64}$/);
const receipt=z.strictObject({reviewId:hex,expiresAt:z.number().int().positive(),
  workerReady:z.literal(true),attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)});
const response=z.strictObject({ok:z.literal(true),result:receipt});
const deny=()=>Error('PDF preparation not confirmed; reconcile before retry.');
export function createPermanentPdfClient(){
  return async(reviewId:string,envelope:ReturnType<typeof authorizeOwnerPdfDestination>)=>{
    const id=hex.parse(reviewId);
    if(envelope.decision.reviewId!==id)throw deny();
    const parent=lstatSync('/run/mail-pdf-storage'),s=lstatSync(PERMANENT_PDF_SOCKET);
    if(!parent.isDirectory()||parent.uid!==0||parent.gid!==0||(parent.mode&0o7777)!==0o755||
      !s.isSocket()||s.uid!==0||s.gid!==process.getgid?.()||(s.mode&0o7777)!==0o660)throw deny();
    const body=Buffer.from(JSON.stringify({reviewId:id,envelope}));
    if(body.length<1||body.length>LIMIT)throw deny();
    const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
    const frame=Buffer.concat([header,body]);body.fill(0);
    return await new Promise<z.infer<typeof receipt>>((resolve,reject)=>{
      const conn=createConnection({path:PERMANENT_PDF_SOCKET,allowHalfOpen:true});
      const chunks:Buffer[]=[];let total=0,done=false;
      const finish=()=>{done=true;clearTimeout(timer);conn.destroy();frame.fill(0);for(const b of chunks)b.fill(0);};
      const fail=()=>{if(!done){finish();reject(deny());}};
      const timer=setTimeout(fail,82000);
      conn.on('error',fail);conn.on('close',fail);
      conn.on('connect',()=>conn.end(frame));
      conn.on('data',part=>{if(done)return;total+=part.length;if(total>LIMIT+4){fail();return;}chunks.push(part);});
      conn.on('end',()=>{
        if(done)return;
        const raw=Buffer.concat(chunks,total);
        try{
          if(raw.length<5||raw.readUInt32BE(0)!==raw.length-4)throw deny();
          const r=response.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(4)))).result;
          if(r.reviewId!==id||r.expiresAt<=Date.now())throw deny();
          finish();resolve(r);
        }catch{fail();}finally{raw.fill(0);}
      });
    });
  };
}
