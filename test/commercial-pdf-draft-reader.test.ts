// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Outbox} from '../src/outbox.ts';
import {readReviewableDraft} from '../src/owner-review-plans.ts';
import {restrictStorageDraftReader} from '../src/commercial-pdf-draft-reader.ts';
test('storage reader is exact, checks suppression and expiry, never broadens ledger access',async()=>{
  const ledger=new Outbox(':memory:');let now=100000;
  try{
    const d=ledger.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    const permit={draftId:d.id,draftDigest:d.digest,expiresAt:now+60000};
    const reader=restrictStorageDraftReader(permit,async id=>readReviewableDraft(ledger.db,id),()=>now);
    assert.equal((await reader(d.id)).digest,d.digest);
    await assert.rejects(reader('12345678-1234-4234-8234-123456789abc'));
    const changed=restrictStorageDraftReader({...permit,draftDigest:'f'.repeat(64)},async id=>readReviewableDraft(ledger.db,id),()=>now);
    await assert.rejects(changed(d.id));
    now=permit.expiresAt;await assert.rejects(reader(d.id));
  }finally{ledger.close();}
});
