// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Dedicated storage draft reader. One independently provisioned exact draft only.
import * as z from 'zod/v4';
import type {OwnerDraftReader} from './owner-review-plans.ts';
const schema=z.strictObject({draftId:z.uuid(),draftDigest:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.number().int().positive()});
export function restrictStorageDraftReader(raw:unknown,read:OwnerDraftReader,clock=Date.now):OwnerDraftReader{
  const permit=schema.parse(raw);
  const check=()=>{const now=clock();if(!Number.isSafeInteger(now)||now<0||now>=permit.expiresAt||permit.expiresAt-now>3600000)throw Error('Storage draft unavailable');};
  check();
  return async id=>{
    check();if(id!==permit.draftId)throw Error('Storage draft unavailable');
    const d=await read(id);check();
    if(d.thread||d.id!==permit.draftId||d.digest!==permit.draftDigest)throw Error('Storage draft unavailable');
    return d;
  };
}
