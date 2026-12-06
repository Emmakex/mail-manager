// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Trusted synthetic issuer client. Path is provisioned locally, never from MCP.
import {createConnection} from 'node:net';
import * as z from 'zod/v4';
import {separatedPdfRequest,separatedPdfReceipt,type SeparatedPdfRequest} from './pdf-separated-worker-protocol.ts';
const envelope=z.strictObject({ok:z.literal(true),result:separatedPdfReceipt});
const deny=()=>Error('PDF separated laboratory socket rejected.');
export async function requestSeparatedPdfFixture(path:string,raw:SeparatedPdfRequest,signal:AbortSignal){
  const input=separatedPdfRequest.parse(raw);
  if(!/^\/run\/mail-pdf-channel-(?:ci|ovh)\.[a-zA-Z0-9]+\/worker\.sock$/.test(path)||signal.aborted||Date.now()>=input.expiresAt)throw deny();
  const data=Buffer.from(JSON.stringify(input));
  if(data.length>16384)throw deny();
  const header=Buffer.alloc(4);header.writeUInt32BE(data.length);
  return new Promise<ReturnType<typeof separatedPdfReceipt.parse>>((resolve,reject)=>{
    const socket=createConnection({path,allowHalfOpen:true});
    let done=false,size=0;const chunks:Buffer[]=[];
    const finish=()=>{done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);socket.destroy();data.fill(0);};
    const abort=()=>{if(!done){finish();reject(deny());}};
    const timer=setTimeout(abort,Math.min(12000,Math.max(0,input.expiresAt-Date.now())));
    signal.addEventListener('abort',abort,{once:true});
    socket.on('error',abort);
    socket.on('close',()=>{if(!done)abort();});
    socket.on('connect',()=>{if(signal.aborted)abort();else socket.write(Buffer.concat([header,data]));});
    socket.on('data',chunk=>{
      if(done)return;size+=chunk.length;
      if(size>4100){abort();return;}chunks.push(chunk);
    });
    socket.on('end',()=>{
      if(done)return;
      try{
        const result=Buffer.concat(chunks,size);
        if(size<5||result.readUInt32BE(0)!==size-4||signal.aborted||Date.now()>=input.expiresAt)throw deny();
        const parsed=envelope.parse(JSON.parse(result.subarray(4).toString('utf8'))).result;
        if(parsed.sha256!==input.expectedSha256)throw deny();
        finish();resolve(parsed);
      }catch{abort();}
    });
    if(signal.aborted)abort();
  });
}
