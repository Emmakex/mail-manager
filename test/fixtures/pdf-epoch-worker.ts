// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Test-only subprocess: fixed in-memory bytes, no downloader, no MCP registration.
// stdin carries only synthetic test data; never use this harness with real credentials.
import * as z from 'zod/v4';
import {readSync,writeSync} from 'node:fs';
import {EpochFencedPdfLab} from '../../src/pdf-epoch-fenced-lab.ts';
import {inspectSyntheticPdfReply} from '../../src/pdf-synthetic-integration-lab.ts';
import {pdfReferenceSchema} from '../../src/pdf-reference-only.ts';
const input=z.strictObject({
  anchor:z.string().min(1).max(2048),ledger:z.string().min(1).max(2048),
  master:z.string().regex(/^[a-f0-9]{64}$/),nonce:z.string().regex(/^[a-f0-9]{64}$/),
  reference:pdfReferenceSchema,
  binding:z.strictObject({subject:z.string(),session:z.string()}),
  review:z.strictObject({reviewed:z.literal(true),host:z.string(),expectedSha256:z.string(),expiresAt:z.number().int()})
});
async function run(){
  // Use inherited file descriptors directly: no lazy libuv/net stream wrapping.
  const buffer=Buffer.alloc(16385);let size=0;
  let i:z.infer<typeof input>;
  try{
    while(size<buffer.length){
      const count=readSync(0,buffer,size,buffer.length-size,null);
      if(count===0)break;
      size+=count;
    }
    if(size>16384)throw Error('limit');
    i=input.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size))));
  }finally{buffer.fill(0);}
  const master=Buffer.from(i.master,'hex');
  try{
    const ledger=new EpochFencedPdfLab(i.anchor,i.ledger,master,()=>1000);
    try{
      const fixture=Buffer.from('%PDF-1.7\nSynthetic subprocess fixture only\n%%EOF\n');
      const result=await inspectSyntheticPdfReply(ledger,i.nonce,i.reference,i.binding,i.review,
        {status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture;})()},()=>1000);
      writeSync(1,JSON.stringify(result));
    }finally{ledger.close();}
  }finally{master.fill(0);}
}
try{await run();}catch{writeSync(1,'{"error":"PDF synthetic worker rejected."}');process.exitCode=1;}
