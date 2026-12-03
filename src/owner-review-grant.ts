// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Pure verification contract for a future independent owner approval broker.
// No key storage, signing endpoint, file writes, authentication or mail transport.
import { verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import * as z from 'zod/v4';
import type { Draft } from './outbox.ts';
import { reviewedSchema, validatePdf } from './reviewed-send.ts';
import type { ReviewedApproval } from './reviewed-send.ts';

export const GRANT_TTL_MS=5*60*1000;
export const MANIFEST_TTL_MS=60*60*1000;
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const ownerGrantSchema=z.strictObject({
  version:z.literal(1),
  audience:z.literal('mail-manager-reviewed-broker'),
  ownerSubject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  nonce:z.uuid(),
  draftId:z.uuid(),
  draftDigest:hash,
  reviewedAt:z.number().int().positive(),
  expiresAt:z.number().int().positive(),
  attachment:reviewedSchema.shape.attachment.unwrap().nullable()
});
export type OwnerGrant=z.infer<typeof ownerGrantSchema>;

// Fixed versioned field order: signer and broker must use the same encoding.
export function ownerGrantBytes(raw:unknown):Buffer{
  const g=ownerGrantSchema.parse(raw);
  return Buffer.from('mail-manager/owner-grant/v1\n'+JSON.stringify([
    g.version,g.audience,g.ownerSubject,g.nonce,g.draftId,g.draftDigest,
    g.reviewedAt,g.expiresAt,g.attachment?.filename??null,g.attachment?.sha256??null,g.attachment?.size??null
  ]),'utf8');
}

export function verifyOwnerGrant(raw:unknown,signature:unknown,opts:{
  publicKey:KeyObject;
  expectedOwner:string;
  draft:Draft; // Must have been loaded and integrity-validated from the real ledger.
  pdf:Buffer;
  now:number;
}):{nonce:string;approval:ReviewedApproval}{
  const g=ownerGrantSchema.parse(raw);
  if(opts.publicKey.type!=='public'||opts.publicKey.asymmetricKeyType!=='ed25519')
    throw Error('Unexpected owner verification key');
  if(typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature))
    throw Error('Invalid owner signature encoding');
  const bytes=Buffer.from(signature,'base64url');
  if(bytes.length!==64||bytes.toString('base64url')!==signature||
     !verify(null,ownerGrantBytes(g),opts.publicKey,bytes))
    throw Error('Invalid owner signature');
  if(!Number.isSafeInteger(opts.now)||opts.now<=0||
     g.ownerSubject!==opts.expectedOwner||
     g.draftId!==opts.draft.id||g.draftDigest!==opts.draft.digest||
     g.reviewedAt>opts.now||g.expiresAt<=opts.now||
     g.expiresAt!==g.reviewedAt+GRANT_TTL_MS)
    throw Error('Owner grant mismatched or expired');
  const approval=reviewedSchema.parse({
    id:g.draftId,digest:g.draftDigest,format:'html-v1',
    expiresAt:g.reviewedAt+MANIFEST_TTL_MS,...(g.attachment?{attachment:g.attachment}:{})
  });
  if(g.attachment)validatePdf(opts.pdf,g.attachment);
  else if(opts.pdf.length!==0)throw Error('Unexpected attachment bytes');
  // This is NOT a persisted approval. The broker must independently check
  // owner authentication, ledger status, suppression and consume the nonce
  // durably exactly once before staging. Never use this alone to authorize send.
  return {nonce:g.nonce,approval};
}
