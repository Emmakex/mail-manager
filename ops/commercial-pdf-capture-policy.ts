// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Generate redacted one-document policy from operator-reviewed metadata.
// No URLs, DNS, network requests, real draft or mail data.
import {randomBytes} from 'node:crypto';
import {syntheticCommercialDraft} from '../src/commercial-pdf-synthetic-draft.ts';
import {parseCommercialPdfCapturePolicy} from '../src/commercial-pdf-captured-flow.ts';
const [filename,size,sha256]=process.argv.slice(2);
if(process.argv.length!==5||!/^[0-9]+$/.test(size??''))throw Error('Exact PDF metadata required');
const now=Date.now(),draft=syntheticCommercialDraft(),expiresAt=now+720000;
const policy=parseCommercialPdfCapturePolicy({purpose:'commercial-pdf-capture-v1',
 binding:{purpose:'commercial-pdf-storage-v1',reviewId:randomBytes(32).toString('hex'),draftId:draft.id,draftDigest:draft.digest,
 attachment:{filename,size:Number(size),sha256},expiresAt:now+780000},expiresAt},now);
process.stdout.write(JSON.stringify({policy,draft:{draftId:draft.id,draftDigest:draft.digest,expiresAt}})+'\n');
