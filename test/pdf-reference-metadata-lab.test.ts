// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observePdfReferenceMetadata} from '../src/pdf-reference-metadata-lab.ts';

const fixture={
  download_url:'https://files.example.test/synthetic-private-path?sig=synthetic-secret',
  file_id:'synthetic-file-id',
  file_name:'synthetic-private-name.pdf',
  mime_type:'application/pdf'
};

test('11G.3 reports only hostname and declared MIME; no positive authorization or provenance',()=>{
  const result=observePdfReferenceMetadata(fixture);
  assert.deepEqual(result,{
    referenceReceived:true,observedHostname:'files.example.test',
    declaredPdfMime:'application/pdf',destinationApproved:false,
    bytesRetrieved:false,provenanceVerified:false,attachmentStored:false,
    approvalCreated:false,sent:false
  });
  const serialized=JSON.stringify(result);
  for(const secret of ['synthetic-private-path','synthetic-secret','synthetic-file-id','synthetic-private-name','download_url'])
    assert.ok(!serialized.includes(secret));
});

test('11G.3 uploaded and generated synthetic inputs receive identical unverified treatment',()=>{
  for(const origin of ['owner-uploaded','chatgpt-generated']){
    const result=observePdfReferenceMetadata({...fixture,file_id:origin,file_name:origin+'.pdf'});
    assert.equal(result.referenceReceived,true);
    assert.equal(result.provenanceVerified,false);
    assert.equal(result.destinationApproved,false);
  }
});

test('11G.3 unknown host is observation only, never a permit',()=>{
  const result=observePdfReferenceMetadata({...fixture,download_url:'https://unreviewed.example.test/file'});
  assert.equal(result.observedHostname,'unreviewed.example.test');
  assert.equal(result.destinationApproved,false);
  assert.equal(result.provenanceVerified,false);
});

test('11G.3 MIME missing stays unknown; non-PDF MIME rejected',()=>{
  const {mime_type:ignored,...withoutMime}=fixture;
  assert.equal(observePdfReferenceMetadata(withoutMime).declaredPdfMime,null);
  assert.throws(()=>observePdfReferenceMetadata({...fixture,mime_type:'text/html'}),/^Error: PDF reference rejected or unavailable\.$/);
});

test('11G.3 rejects unsafe or noncanonical URLs without echoing raw input',()=>{
  for(const download_url of [
    'http://files.example.test/a','https://files.example.test:443/a',
    'https://files.example.test:8443/a','https://user:secret@files.example.test/a',
    'https://files.example.test/a#secret','https://127.0.0.1/a',
    'https://[::1]/a','https://localhost/a','https://FILES.example.test/a',
    'https://files.example.test/a b','https://files.example.test/a/../b',
    'file:///tmp/test.pdf','https://files.example.test/a'+String.fromCharCode(10)
  ]){
    assert.throws(()=>observePdfReferenceMetadata({...fixture,download_url}),/^Error: PDF reference rejected or unavailable\.$/);
  }
});

test('11G.3 rejects missing or extra fields and non-object input',()=>{
  for(const raw of [null,[],{}, {...fixture,file_id:''},{...fixture,approve:true},{...fixture,download_url:42}]){
    assert.throws(()=>observePdfReferenceMetadata(raw),/^Error: PDF reference rejected or unavailable\.$/);
  }
});
