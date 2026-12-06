// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Test-only fixed synthetic transport; no live DNS or HTTPS adapter.
import {readSync,writeSync} from 'node:fs';
import {separatedPdfRequest,separatedPdfReceipt} from '../../src/pdf-separated-worker-protocol.ts';
import {retrievePdfWithTransport,type PdfTransport} from '../../src/chatgpt-pdf-download.ts';
const buffer=Buffer.alloc(16385);
let bytes:Buffer|undefined;
try{
  let size=0;
  while(size<buffer.length){const n=readSync(0,buffer,size,buffer.length-size,null);if(!n)break;size+=n;}
  if(size>16384)throw Error('limit');
  const input=separatedPdfRequest.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size))));
  const fixture=Buffer.from('%PDF-1.7\nSynthetic owner fixture\n%%EOF\n');
  const transport:PdfTransport={
    async resolve4(){return ['8.8.8.8'];},
    async open(){return {reply:{status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture;})()},close(){}};}
  };
  const result=await retrievePdfWithTransport(input.download_url,{host:input.host,expiresAt:input.expiresAt},input.mime,transport,undefined,input.expectedSha256);
  bytes=result.bytes;
  writeSync(1,JSON.stringify(separatedPdfReceipt.parse({syntheticIntegrityVerified:true,size:result.size,sha256:result.sha256,mime:result.mime,
    destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false})));
}catch{writeSync(1,'{"error":"PDF separated laboratory worker rejected."}');process.exitCode=1;}
finally{buffer.fill(0);bytes?.fill(0);}
