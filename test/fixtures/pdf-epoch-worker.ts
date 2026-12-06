// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Test-only subprocess: fixed in-memory bytes, no downloader, no MCP registration.
// stdin carries only synthetic test data; never use this harness with real credentials.
import * as z from 'zod/v4';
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
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of process.stdin){
    const b=Buffer.from(chunk);size+=b.length;
    if(size>16384)throw Error('limit');chunks.push(b);
  }
  const i=input.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));
  const master=Buffer.from(i.master,'hex');
  try{
    const ledger=new EpochFencedPdfLab(i.anchor,i.ledger,master,()=>1000);
    try{
      const fixture=Buffer.from('%PDF-1.7\nSynthetic subprocess fixture only\n%%EOF\n');
      const result=await inspectSyntheticPdfReply(ledger,i.nonce,i.reference,i.binding,i.review,
        {status:200,headers:{'content-type':'application/pdf'},body:(async function*(){yield fixture;})()},()=>1000);
      process.stdout.write(JSON.stringify(result));
    }finally{ledger.close();}
  }finally{master.fill(0);}
}
try{await run();}catch{process.stdout.write('{"error":"PDF synthetic worker rejected."}');process.exitCode=1;}
