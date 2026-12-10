// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// One request, one connection, no retries. Server-side only.
import {createConnection} from 'node:net';
import {lstatSync} from 'node:fs';
import {MAX_BROKER_RECEIPT,encodeBrokerRequest,parseBrokerReceipt} from './owner-review-wire.ts';
import type {BrokerReceipt} from './owner-review-wire.ts';
import {ownerGrantSchema} from './owner-review-grant.ts';

export const OWNER_BROKER_SOCKET='/run/mail-manager-owner-broker.sock';
export const BROKER_TIMEOUT_MS=20000;

// Only for an independently authenticated owner controller decision. The path
// and clock are trusted server configuration, never request parameters.
export function submitPrivateReview(grant:unknown,signature:unknown,pdf:Buffer,opts:{
 socketPath:string;timeoutMs?:number;clock?:()=>number;
}):Promise<BrokerReceipt>{
 const g=ownerGrantSchema.parse(grant),payload=encodeBrokerRequest(g,signature,pdf);
 const now=opts.clock??Date.now;
 if(g.expiresAt<=now()||g.reviewedAt>now())throw Error('Grant expired or future dated');
 const timeout=opts.timeoutMs??BROKER_TIMEOUT_MS;
 if(!Number.isInteger(timeout)||timeout<1||timeout>BROKER_TIMEOUT_MS)throw Error('Invalid timeout');
 return new Promise((resolve,reject)=>{
  const socket=createConnection({path:opts.socketPath,allowHalfOpen:true});
  const chunks:Buffer[]=[];let total=0,settled=false;
  const fail=()=>{
   if(settled)return;
   settled=true;clearTimeout(timer);socket.destroy();
   // An interrupted response may mean a manifest already exists.
   reject(Error('Approval not confirmed; reconcile before retrying'));
  };
  const timer=setTimeout(fail,timeout);
  socket.on('error',fail);
  socket.on('connect',()=>{socket.end(payload);});
  socket.on('data',(chunk:Buffer)=>{
   total+=chunk.length;
   if(total>MAX_BROKER_RECEIPT){fail();return;}
   chunks.push(chunk);
  });
  socket.on('end',()=>{
   if(settled)return;
   try{
    const receipt=parseBrokerReceipt(Buffer.concat(chunks),g,now());
    settled=true;clearTimeout(timer);socket.destroy();resolve(receipt);
   }catch{fail();}
  });
  socket.on('close',()=>{if(!settled)fail();});
 });
}
export function submitOwnerReview(grant:unknown,signature:unknown,pdf:Buffer){
 // Root controls /run and socket pathname. The dedicated portal uid is
 // checked by the server, in addition to the signed grant.
 const parent=lstatSync('/run'),s=lstatSync(OWNER_BROKER_SOCKET);
 if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o022)!==0||
    !s.isSocket()||s.uid!==0||(s.mode&0o777)!==0o660)
   throw Error('Unsafe private broker socket');
 return submitPrivateReview(grant,signature,pdf,{socketPath:OWNER_BROKER_SOCKET});
}
