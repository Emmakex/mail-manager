// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {createConnection} from 'node:net';
import * as z from 'zod/v4';
import {pdfDigestRequest,pdfDigestResult,PDF_DIGEST_LIMIT,type PdfDigest} from './pdf-digest-protocol.ts';
export const PDF_DIGEST_SOCKET='/run/mail-pdf-digest.sock';
const rejected=()=>Error('PDF digest unavailable; no automatic retry');
export function createPdfDigestClient(path=PDF_DIGEST_SOCKET):PdfDigest{
  return async raw=>{
    const bytes=Buffer.from(JSON.stringify(pdfDigestRequest.parse(raw)));
    if(bytes.length>PDF_DIGEST_LIMIT)throw rejected();
    return await new Promise((resolve,reject)=>{
      const socket=createConnection({path,allowHalfOpen:true});
      const header=Buffer.alloc(4);header.writeUInt32BE(bytes.length);
      const parts:Buffer[]=[];let size=0;
      const timer=setTimeout(()=>socket.destroy(rejected()),18000);
      socket.on('error',()=>reject(rejected()));
      socket.on('close',()=>{clearTimeout(timer);reject(rejected());});
      socket.on('connect',()=>socket.end(Buffer.concat([header,bytes])));
      socket.on('data',part=>{size+=part.length;if(size>4096+4){socket.destroy(rejected());return;}parts.push(part);});
      socket.on('end',()=>{
        try{
          const frame=Buffer.concat(parts);
          if(frame.length<5||frame.readUInt32BE(0)!==frame.length-4)throw rejected();
          const response=z.strictObject({ok:z.literal(true),result:pdfDigestResult}).parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(frame.subarray(4))));
          resolve(response.result);
        }catch{reject(rejected());}finally{socket.destroy();}
      });
    });
  };
}
