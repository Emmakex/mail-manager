// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// 11G.3.4-D offline laboratory only. No gateway registration, network or durable permit.
// Caller must supply synthetic fixtures and a trusted simulated review; this is NOT authentication.
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {parsePdfReferenceUrl,pdfReferenceSchema} from './pdf-reference-only.ts';

const denied=()=>Error('PDF laboratory review rejected.');
const MAX_TTL=15*60*1000;
const MAX_PENDING=128;
const hex=/^[a-f0-9]{64}$/;
type Binding=Readonly<{subject:string;session:string}>;
type Review=Readonly<{reviewed:true;host:string;expectedSha256:string;expiresAt:number}>;
type Entry=Readonly<{commitment:Buffer;issuedAt:number;expiresAt:number}>;
function exactKeys(v:unknown,keys:string[]):v is Record<string,unknown>{
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
}
function identity(v:unknown):v is string{
  return typeof v==='string'&&v.length>0&&v.length<=512&&/^[!-~]+$/.test(v);
}
export class OfflinePdfReviewLab{
  readonly #key=randomBytes(32);
  readonly #pending=new Map<string,Entry>();
  #lastTime=0;
  readonly #clock:()=>number;
  constructor(clock:()=>number=Date.now){this.#clock=clock;}
  #time(){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now<this.#lastTime)throw denied();
    this.#lastTime=now;return now;
  }
  #commit(raw:unknown,binding:Binding,review:Review){
    if(!exactKeys(binding,['subject','session'])||!identity(binding.subject)||!identity(binding.session)||
       !exactKeys(review,['reviewed','host','expectedSha256','expiresAt'])||review.reviewed!==true||
       typeof review.host!=='string'||typeof review.expectedSha256!=='string'||!hex.test(review.expectedSha256)||
       !Number.isSafeInteger(review.expiresAt))throw denied();
    const pdf=pdfReferenceSchema.parse(raw);
    const u=parsePdfReferenceUrl(pdf.download_url);
    // Explicit MIME and exact host required. Observed hostnames are NOT defaults.
    if(pdf.mime_type!=='application/pdf'||u.hostname!==review.host)throw denied();
    return createHmac('sha256',this.#key).update(JSON.stringify([
      'mail-pdf-offline-review-v1',binding.subject,binding.session,review.host,
      pdf.download_url,pdf.file_id,pdf.mime_type,pdf.file_name??null,
      review.expectedSha256,review.expiresAt
    ])).digest();
  }
  issueSynthetic(raw:unknown,binding:Binding,review:Review):string{
    try{
      const now=this.#time(),commitment=this.#commit(raw,binding,review);
      if(review.expiresAt<=now||review.expiresAt-now>MAX_TTL)throw denied();
      for(const [id,e] of this.#pending)if(e.expiresAt<=now)this.#pending.delete(id);
      if(this.#pending.size>=MAX_PENDING)throw denied();
      const id=randomBytes(32).toString('hex');
      if(this.#pending.has(id))throw denied();
      this.#pending.set(id,{commitment,issuedAt:now,expiresAt:review.expiresAt});
      return id;
    }catch{throw denied();}
  }
  consumeSynthetic(id:string,raw:unknown,binding:Binding,review:Review){
    try{
      if(typeof id!=='string'||!hex.test(id))throw denied();
      const entry=this.#pending.get(id);
      if(!entry)throw denied();
      // Burn on any attempt at a known nonce. Synchronous, single-process only.
      this.#pending.delete(id);
      const now=this.#time();
      if(now<entry.issuedAt||now>=entry.expiresAt)throw denied();
      const actual=this.#commit(raw,binding,review);
      if(!timingSafeEqual(entry.commitment,actual))throw denied();
      return {labMatch:true,destinationApproved:false,provenanceVerified:false,
        bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
    }catch{throw denied();}
  }
}
