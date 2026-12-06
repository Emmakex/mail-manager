// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// 11G.4-C: offline integration only. No MCP registration or live transport.
// The local harness supplies a synthetic in-memory response, identity and review.
import {createHash,timingSafeEqual} from 'node:crypto';
import {collectPdfReply} from './chatgpt-pdf-download.ts';
import {DurablePdfReviewLab} from './pdf-durable-review-lab.ts';

type Binding=Parameters<DurablePdfReviewLab['consumeSynthetic']>[2];
type Review=Parameters<DurablePdfReviewLab['consumeSynthetic']>[3];
type Reply=Parameters<typeof collectPdfReply>[0];
const deny=()=>Error('PDF synthetic integration rejected.');
export async function inspectSyntheticPdfReply(
  ledger:Pick<DurablePdfReviewLab,'consumeSynthetic'>,nonce:string,reference:unknown,binding:Binding,review:Review,
  reply:Reply,clock:()=>number=Date.now
){
  let bytes:Buffer|undefined;
  try{
    // Capture review values before the asynchronous response processing.
    const expected=review.expectedSha256,expiresAt=review.expiresAt;
    const match=ledger.consumeSynthetic(nonce,reference,binding,review);
    if(!match.labMatch)throw deny();
    const before=clock();
    if(!Number.isSafeInteger(before)||before<0||before>=expiresAt)throw deny();
    // Only the existing bounded response collector is exercised; no DNS/HTTP.
    bytes=await collectPdfReply(reply);
    const after=clock();
    if(!Number.isSafeInteger(after)||after<before||after>=expiresAt)throw deny();
    const hash=createHash('sha256').update(bytes).digest();
    if(!/^[a-f0-9]{64}$/.test(expected)||!timingSafeEqual(hash,Buffer.from(expected,'hex')))throw deny();
    return {syntheticIntegrityVerified:true,size:bytes.length,sha256:hash.toString('hex'),
      mime:'application/pdf',destinationApproved:false,provenanceVerified:false,
      bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
  }catch{throw deny();}
  finally{bytes?.fill(0);}
}
