// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {syntheticCommercialDraft,syntheticCommercialReader,SYNTHETIC_DRAFT_ID} from '../src/commercial-pdf-synthetic-draft.ts';
import {restrictStorageDraftReader} from '../src/commercial-pdf-draft-reader.ts';
test('synthetic pilot fixture is stable and has no real recipient or ledger dependency',async()=>{
  const a=syntheticCommercialDraft(),b=syntheticCommercialDraft();
  assert.deepEqual(a,b);assert.equal(a.id,SYNTHETIC_DRAFT_ID);
  assert.match(a.to,/@example\.invalid$/);assert.match(a.from,/@example\.invalid$/);
  let now=100000;
  const reader=restrictStorageDraftReader({draftId:a.id,draftDigest:a.digest,expiresAt:now+60000},syntheticCommercialReader(),()=>now);
  assert.deepEqual(await reader(a.id),a);
  await assert.rejects(reader('12345678-1234-4234-8234-123456789abd'));
  now+=60001;await assert.rejects(reader(a.id));
});
