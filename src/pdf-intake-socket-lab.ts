// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Synthetic-only private channel. No production service or public listener installed.
// DAC identity provisioned by trusted harness; no caller-supplied path or credentials.
import {createServer,createConnection,type Socket} from 'node:net';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import {pdfReferenceSchema} from './pdf-reference-only.ts';
import type {PdfIntakeAdapter,PdfIntakeReceipt} from './pdf-reference-intake-lab.ts';
const LIMIT=16384,RECEIPT=4096;
const deny=()=>Error('PDF laboratory intake unavailable.');
const input=z.strictObject({pdf:pdfReferenceSchema});
const receipt=z.strictObject({
  reviewId:z.string().regex(/^[a-f0-9]{64}$/),reviewPath:z.string().max(128),expiresAt:z.number().int().positive(),
  syntheticOnly:z.literal(true),destinationApproved:z.literal(false),provenanceVerified:z.literal(false),bytesRetrieved:z.literal(false),
  attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)
}).refine(r=>r.reviewPath==='/owner/pdf-review?reviewId='+r.reviewId);
const envelope=z.strictObject({ok:z.literal(true),result:receipt});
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
// This server must be hosted behind an owner-controlled private socket.
// Node does not expose SO_PEERCRED here; DAC alone is a laboratory boundary.
export function makePdfIntakeSocketLab(intake:PdfIntakeAdapter){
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
          const result=receipt.parse(await intake.acceptSynthetic(request.pdf));
          if(!conn.destroyed)conn.end(encode({ok:true,result},RECEIPT));
        }catch{if(!conn.destroyed)conn.end(encode({ok:false,error:'PDF laboratory intake unavailable.'},RECEIPT));}
        finally{bytes?.fill(0);}
      })();
    });
  });
  return {server,close:()=>{for(const socket of sockets)socket.destroy();server.close();}};
}
export function createPdfIntakeSocketLab(path:string,expectedUid:number,expectedGid?:number):{acceptSynthetic:(raw:unknown)=>Promise<PdfIntakeReceipt>}{
  return {async acceptSynthetic(raw){
    try{
      const meta=lstatSync(path);
      if(!meta.isSocket()||meta.uid!==expectedUid||(meta.mode&0o777)!==(expectedGid===undefined?0o600:0o660)||(expectedGid!==undefined&&meta.gid!==expectedGid))throw deny();
      const request=encode(input.parse({pdf:raw}),LIMIT);
      return await new Promise<z.infer<typeof receipt>>((resolve,reject)=>{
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
