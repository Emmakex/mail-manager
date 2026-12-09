// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectCommercialPdfReference} from '../src/commercial-pdf-intake-tool.ts';
test('reference inspection returns only host and bounded metadata statuses',()=>{
 const pdf={download_url:'https://example.com/private.pdf?sig=secret',file_id:'private-id',file_name:'fixture.pdf',mime_type:'application/pdf'};
 const r=inspectCommercialPdfReference({pdf,expectedFilename:'fixture.pdf'});
 assert.deepEqual(r,{referenceHost:'example.com',mimeStatus:'pdf',filenameStatus:'matches',bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false});
 assert.ok(!JSON.stringify(r).includes('secret'));assert.ok(!JSON.stringify(r).includes('private-id'));
 assert.equal(inspectCommercialPdfReference({pdf:{...pdf,mime_type:undefined,file_name:undefined},expectedFilename:'fixture.pdf'}).mimeStatus,'missing');
 assert.equal(inspectCommercialPdfReference({pdf,expectedFilename:'other.pdf'}).filenameStatus,'different');
 assert.throws(()=>inspectCommercialPdfReference({pdf:{...pdf,download_url:'http://example.com/file'},expectedFilename:'fixture.pdf'}));
});
