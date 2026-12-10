// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {collectPdfReply,reviewedPdfTarget,publicPdfIpv4,activePdfPermit} from '../src/chatgpt-pdf-download.ts';
import {MAX_PDF} from '../src/reviewed-send.ts';
const host='files.example.invalid',url='https://'+host+'/file?sig=synthetic';
test('exact canonical destination; no implicit trusted host or private IP',()=>{
  assert.equal(reviewedPdfTarget(url,host).href,url);
  for(const x of ['http://'+host+'/file','https://'+host+'.evil.invalid/file','https://'+host+'@evil.invalid/file','https://'+host+':443/file','https://'+host+'/file#x','https://'+host+'/a/../file','https://127.0.0.1/file','https://'+host+'\\@evil.invalid/file'])assert.throws(()=>reviewedPdfTarget(x,host));
  for(const ip of ['127.0.0.1','10.1.1.1','169.254.169.254','100.64.0.1','192.0.2.1','192.168.1.1','::1','::ffff:8.8.8.8','224.1.1.1'])assert.equal(publicPdfIpv4(ip),false);
  assert.equal(publicPdfIpv4('8.8.8.8'),true);
});
test('temporary exact host permit fails closed',()=>{
  const now=1000000;
  assert.deepEqual(activePdfPermit({host,expiresAt:now+900000},now),{host,expiresAt:now+900000});
  for(const p of [null,{}, {host,expiresAt:now},{host,expiresAt:now+900001},{host:'*.example.invalid',expiresAt:now+1},{host,expiresAt:now+1,extra:true}])assert.throws(()=>activePdfPermit(p,now));
});
const pdf=Buffer.from('%PDF-1.7\nsynthetic fixture\n%%EOF\n');
function reply(bytes=pdf,headers:Record<string,string|string[]|undefined>={'content-type':'application/pdf'},status=200){
  return {status,headers,body:(async function*(){yield bytes.subarray(0,3);yield bytes.subarray(3);})()};
}
test('bounded PDF response collection rejects unsafe or incomplete bytes',async()=>{
  assert.deepEqual(await collectPdfReply(reply(pdf,{'content-type':'application/pdf','content-length':String(pdf.length)})),pdf);
  for(const r of [
    reply(pdf,{'content-type':'application/pdf'},302),
    reply(pdf,{'content-type':'application/octet-stream'}),
    reply(pdf,{'content-type':'application/pdf','content-range':'bytes 0-5/99'}),
    reply(pdf,{'content-type':'application/pdf','content-encoding':'gzip'}),
    reply(pdf,{'content-type':'application/pdf','content-length':'6'}),
    reply(pdf,{'content-type':'application/pdf','content-length':String(MAX_PDF+1)}),
    reply(Buffer.alloc(MAX_PDF+1)),
    reply(Buffer.from('%PDF-1.7\nmissing eof')),
    reply(Buffer.from('not pdf %%EOF'))
  ])await assert.rejects(collectPdfReply(r));
});

test('response rejection records bounded phase without revealing response data',async()=>{
  for(const [r,expected] of [[reply(pdf,{'content-type':'application/pdf'},403),'download-http-status'],[reply(pdf,{'content-type':'application/octet-stream'}),'download-headers'],[reply(Buffer.from('%PDF-1.7\\nmissing eof')),'download-format']] as const){
    let last='';await assert.rejects(collectPdfReply(r,()=>{},phase=>{last=phase;}));assert.equal(last,expected);
  }
});
