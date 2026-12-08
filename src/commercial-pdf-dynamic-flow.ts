// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Reference-first owner intake; no DNS, retrieval or browser URL injection.
import {commercialPdfOfferInput,commercialPdfOfferReceipt} from './commercial-pdf-intake-tool.ts';
import {deriveCommercialStoragePermit,parseCommercialStoragePolicy,type CommercialStoragePolicy} from './commercial-pdf-storage-permit.ts';
import {CommercialPdfStorageFlow} from './commercial-pdf-storage-flow.ts';
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {CommercialStorageRequest} from './commercial-pdf-worker.ts';
const deny=()=>Error('Commercial PDF selection unavailable; do not retry.');
export class CommercialPdfDynamicFlow{
  readonly #policy:CommercialStoragePolicy;
  readonly #consent:CommercialPdfConsent;
  readonly #sessions:OwnerSessions;
  readonly #key:Buffer;
  readonly #dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>;
  readonly #burn:()=>void;
  readonly #clock:()=>number;
  #flow?:CommercialPdfStorageFlow;
  #used=false;
  constructor(raw:unknown,consent:CommercialPdfConsent,sessions:OwnerSessions,key:Buffer,dispatch:(r:CommercialStorageRequest,active:()=>boolean)=>Promise<unknown>,burn:()=>void,clock=Date.now){
    this.#policy=parseCommercialStoragePolicy(raw,clock());this.#consent=consent;this.#sessions=sessions;
    if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
    this.#key=Buffer.from(key);this.#dispatch=dispatch;this.#burn=burn;this.#clock=clock;
  }
  offer(raw:unknown){
    if(this.#used)throw deny();
    const r=commercialPdfOfferInput.parse(raw),b=this.#policy.binding;
    if(r.draftId!==b.draftId||r.draftDigest!==b.draftDigest||r.pdf.mime_type!=='application/pdf'||
      r.pdf.file_name!==undefined&&r.pdf.file_name!==b.attachment.filename)throw deny();
    const permit=deriveCommercialStoragePermit(this.#policy,r.pdf.download_url,this.#clock());
    this.#burn();this.#used=true;
    try{
      this.#flow=new CommercialPdfStorageFlow(permit,this.#consent,this.#sessions,this.#key,this.#dispatch,this.#clock);
      return commercialPdfOfferReceipt.parse({...this.#flow.offer(r.pdf.download_url),attachmentStored:false,approvalCreated:false,sent:false});
    }catch{this.#flow?.close();this.#flow=undefined;throw deny();}
    finally{this.#key.fill(0);}
  }
  #get(){if(!this.#flow)throw deny();return this.#flow;}
  previewStart(id:string,token:unknown){return this.#get().previewStart(id,token);}
  start(id:string,token:unknown,csrf:unknown){return this.#get().start(id,token,csrf);}
  review(id:string,token:unknown){return this.#get().review(id,token);}
  decide(id:string,token:unknown,csrf:unknown,decision:unknown){return this.#get().decide(id,token,csrf,decision);}
  store(id:string,token:unknown){return this.#get().store(id,token);}
  close(){this.#used=true;this.#flow?.close();this.#flow=undefined;this.#key.fill(0);}
}
