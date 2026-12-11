// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline fixture: exercises actual response collector, never invokes DNS or HTTPS.
import {readFileSync} from 'node:fs';
import {collectPdfReply} from '../src/chatgpt-pdf-download.ts';
import {pdfDigestRequest,pdfDigestResult,PDF_DIGEST_LIMIT} from '../src/pdf-digest-protocol.ts';
import {sha256} from '../src/reviewed-send.ts';
const input=readFileSync(0);
if(input.length>PDF_DIGEST_LIMIT)throw Error('fixture limit');
const text=new TextDecoder('utf-8',{fatal:true}).decode(input);
const request=pdfDigestRequest.parse(JSON.parse(text));
if(JSON.stringify(request)!==text||request.download_url!=='https://files.example.invalid/fixture?sig=synthetic'||request.mime_type!=='application/pdf')throw Error('fixture mismatch');
const pdf=Buffer.from('%PDF-1.7\nsynthetic transport fixture\n%%EOF\n');
const bytes=await collectPdfReply({status:200,headers:{'content-type':'application/pdf','content-length':String(pdf.length)},body:(async function*(){yield pdf.subarray(0,7);yield pdf.subarray(7);})()});
process.stdout.write(JSON.stringify(pdfDigestResult.parse({size:bytes.length,sha256:sha256(bytes),mime:'application/pdf',bytesRetrieved:true,attachmentStored:false,approvalCreated:false,sent:false})));
