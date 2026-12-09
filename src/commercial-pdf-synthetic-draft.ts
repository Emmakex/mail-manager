// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// A fixed synthetic draft, never inserted into the real ledger or sent.
import {makeDraft} from './outbox.ts';
import {parseOwnerDraft} from './owner-draft-reader.ts';
import type {OwnerDraftReader} from './owner-review-plans.ts';
export const SYNTHETIC_DRAFT_ID='12345678-1234-4234-8234-123456789abc';
export function syntheticCommercialDraft(){
  return parseOwnerDraft({...makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',
    subject:'Synthetic PDF storage test',body:'Synthetic fixture only. Do not send.',
    basis:'Explicit synthetic operator test',evidenceUrl:'https://example.invalid/test'},'sender@example.invalid',0),id:SYNTHETIC_DRAFT_ID},SYNTHETIC_DRAFT_ID);
}
export function syntheticCommercialReader():OwnerDraftReader{
  return async id=>{if(id!==SYNTHETIC_DRAFT_ID)throw Error('Synthetic draft unavailable');return syntheticCommercialDraft();};
}
