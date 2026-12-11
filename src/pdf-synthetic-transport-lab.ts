// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline transport seam; no DNS/HTTP imports. Trusted fixture factory only.
import {collectPdfReply} from './pdf-reply-collector.ts';
type Reply=Parameters<typeof collectPdfReply>[0];
export type SyntheticReplyFactory=(signal:AbortSignal)=>Promise<Reply>;
export async function runAuthorizedSyntheticTask<T>(factory:(signal:AbortSignal,check:()=>void)=>Promise<T>,active:()=>boolean,expiresAt:number,clock:()=>number,discard:(value:T)=>void){
  const controller=new AbortController();
  const deny=()=>Error('PDF synthetic transport rejected.');
  const started=clock();
  let last=started;
  const check=()=>{
    try{
      const now=clock();
      if(!active()||!Number.isSafeInteger(now)||now<0||now<last||now>=expiresAt||now-started>=12000)throw deny();
      last=now;
    }catch{controller.abort();throw deny();}
    if(controller.signal.aborted)throw deny();
  };
  check();
  // Abort stalled cooperative transports on revocation or deadline, even without chunks.
  let rejectAbort:()=>void=()=>{};
  const cancelled=new Promise<never>((_resolve,reject)=>{rejectAbort=()=>reject(deny());});
  controller.signal.addEventListener('abort',rejectAbort,{once:true});
  const timer=setInterval(()=>{try{check();}catch{/* abort listener rejects race */}},25);
  let abandoned=false;
  const work=(async()=>{
    check();
    const value=await factory(controller.signal,check);
    try{check();if(abandoned)throw deny();return value;}catch{discard(value);throw deny();}
  })();
  try{return await Promise.race([work,cancelled]);}
  catch{abandoned=true;controller.abort();throw deny();}
  finally{clearInterval(timer);controller.signal.removeEventListener('abort',rejectAbort);}
}

export async function runAuthorizedSyntheticBytes(factory:(signal:AbortSignal,check:()=>void)=>Promise<Buffer>,active:()=>boolean,expiresAt:number,clock:()=>number){
  return runAuthorizedSyntheticTask(factory,active,expiresAt,clock,bytes=>bytes.fill(0));
}
export async function collectAuthorizedSyntheticReply(factory:SyntheticReplyFactory,active:()=>boolean,expiresAt:number,clock:()=>number){
  return runAuthorizedSyntheticBytes(async(signal,check)=>{
    const reply=await factory(signal);check();
    return collectPdfReply(reply,check);
  },active,expiresAt,clock);
}
