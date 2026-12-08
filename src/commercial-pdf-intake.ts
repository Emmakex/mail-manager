// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {commercialPdfOfferInput,commercialPdfOfferReceipt,type CommercialPdfIntake} from './commercial-pdf-intake-tool.ts';
import {parseCommercialStoragePermit,checkCommercialStoragePermit} from './commercial-pdf-storage-permit.ts';
import type {CommercialPdfStorageFlow} from './commercial-pdf-storage-flow.ts';
export function makeCommercialPdfIntake(rawPermit:unknown,flow:CommercialPdfStorageFlow,burn:()=>void,clock=Date.now):CommercialPdfIntake{
  const permit=parseCommercialStoragePermit(rawPermit,clock());let used=false;
  return {offer(raw){
    const r=commercialPdfOfferInput.parse(raw);
    if(used||r.draftId!==permit.binding.draftId||r.draftDigest!==permit.binding.draftDigest||
      r.pdf.mime_type!==undefined&&r.pdf.mime_type!=='application/pdf'||
      r.pdf.file_name!==undefined&&r.pdf.file_name!==permit.binding.attachment.filename)throw Error('Offer unavailable');
    checkCommercialStoragePermit(permit,r.pdf.download_url,permit.binding,permit.expiresAt,clock());
    // Persistent one-use marker supplied by the isolated owner runtime.
    burn();used=true;
    return commercialPdfOfferReceipt.parse({...flow.offer(r.pdf.download_url),attachmentStored:false,approvalCreated:false,sent:false});
  }};
}
