// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {separatedPdfRequest} from '../src/pdf-separated-worker-protocol.ts';
import {runSeparatedPdfFixture} from '../src/pdf-separated-worker-lab.ts';
const input={download_url:'https://fixture.example.test/a?sig=synthetic-secret',host:'fixture.example.test',expectedSha256:'a'.repeat(64),expiresAt:Date.now()+60000,mime:'application/pdf' as const};
test('separated worker request forbids credentials, state paths, nonce and live targets',()=>{
  assert.equal(separatedPdfRequest.safeParse(input).success,true);
  for(const field of ['master','nonce','anchor','ledger','token','binding','reference'])assert.equal(separatedPdfRequest.safeParse({...input,[field]:'synthetic'}).success,false);
  assert.equal(separatedPdfRequest.safeParse({...input,download_url:'https://example.com/a',host:'example.com'}).success,false);
});
test('separated launcher refuses already cancelled requests',async()=>{
  const c=new AbortController();c.abort();
  await assert.rejects(runSeparatedPdfFixture(input,c.signal));
});
