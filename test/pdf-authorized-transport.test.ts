// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offline fake resolver/HTTPS transport; no sockets or DNS are opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {retrievePdfWithTransport,type PdfTransport,type PdfPinnedTarget} from '../src/chatgpt-pdf-download.ts';
const host='fixture.example.test',url='https://'+host+'/pdf?sig=synthetic';
const fixture=Buffer.from('%PDF-1.7\nSynthetic transport fixture\n%%EOF\n');
const digest=createHash('sha256').update(fixture).digest('hex');
const permit=()=>({host,expiresAt:Date.now()+60000});
function setup(addresses=['8.8.8.8'],status=200){
  const calls={dns:0,open:0,close:0,reads:0,target:undefined as PdfPinnedTarget|undefined};
  const transport:PdfTransport={
    async resolve4(name){assert.equal(name,host);calls.dns++;return addresses;},
    async open(target){calls.open++;calls.target=target;return {reply:{status,headers:{'content-type':'application/pdf'},body:(async function*(){calls.reads++;yield fixture;})()},close(){calls.close++;}};}
  };
  return {calls,transport};
}
test('transport pins numeric address and original TLS hostname and verifies independent digest',async()=>{
  const f=setup(),r=await retrievePdfWithTransport(url,permit(),'application/pdf',f.transport,undefined,digest);
  assert.deepEqual(f.calls.target,{address:'8.8.8.8',host,path:'/pdf?sig=synthetic'});
  assert.equal(r.sha256,digest);assert.deepEqual(r.bytes,fixture);assert.equal(f.calls.close,1);
});
test('wrong host, invalid digest and pre-abort prevent DNS',async()=>{
  const f=setup(),c=new AbortController();c.abort();
  await assert.rejects(retrievePdfWithTransport(url,{...permit(),host:'other.test'},undefined,f.transport));
  await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,f.transport,undefined,'bad'));
  await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,f.transport,c.signal,digest));
  assert.equal(f.calls.dns,0);assert.equal(f.calls.open,0);
});
test('mixed public and nonpublic DNS answers prevent HTTPS',async()=>{
  for(const addresses of [[],['8.8.8.8','127.0.0.1'],['::1'],Array(33).fill('8.8.8.8')]){
    const f=setup(addresses);await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,f.transport));
    assert.equal(f.calls.open,0);
  }
});
test('abort during DNS prevents HTTPS even if resolver returns addresses',async()=>{
  const f=setup(),c=new AbortController();
  const t:PdfTransport={...f.transport,async resolve4(){c.abort();return ['8.8.8.8'];}};
  await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,t,c.signal,digest));
  assert.equal(f.calls.open,0);
});
test('redirect and digest mismatch reject and close transport without retry',async()=>{
  for(const [status,hash] of [[302,digest],[200,'a'.repeat(64)]] as const){
    const f=setup(undefined,status);
    await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,f.transport,undefined,hash));
    assert.equal(f.calls.open,1);assert.equal(f.calls.close,1);
    assert.equal(f.calls.reads,status===302?0:1);
  }
});
test('abort during body collection discards result and closes transport',async()=>{
  const c=new AbortController(),f=setup();
  const t:PdfTransport={...f.transport,async open(target,signal){
    const opened=await f.transport.open(target,signal);
    return {...opened,reply:{...opened.reply,body:(async function*(){yield fixture.subarray(0,5);c.abort();yield fixture.subarray(5);})()}};
  }};
  await assert.rejects(retrievePdfWithTransport(url,permit(),undefined,t,c.signal,digest));
  assert.equal(f.calls.close,1);
});
