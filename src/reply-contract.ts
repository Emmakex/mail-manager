// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Text-only reply to an exact direct child of an accepted first contact.
// No arbitrary header, Reply-To, attachment, or recipient override.
import * as z from 'zod/v4';
export const replyIdSchema=z.string().regex(/^REP-[0-9]{4,12}$/);
export const messageIdSchema=z.string().max(500).regex(/^<[A-Za-z0-9._%+=!#$&'*^~-]{1,250}@[A-Za-z0-9.-]{1,240}>$/);
const address=z.email().max(254).regex(/^[^\s,;<>]+$/);
const uid=z.number().int().min(1).max(4294967295);
const validity=z.string().regex(/^[1-9][0-9]{0,9}$/);
const hex=z.string().regex(/^[a-f0-9]{64}$/);
export const replyReferenceSchema=z.strictObject({brand:z.enum(['kairoseth','iaempleado','fliparas']),reply:replyIdSchema,snapshot:hex});
export type ReplyReference=z.infer<typeof replyReferenceSchema>;
// Only the restricted, credentialed CRM bridge may use this internal input.
export const replyPrepareInputSchema=z.strictObject({
  brand:replyReferenceSchema.shape.brand,replyId:replyIdSchema,leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),
  originalId:z.uuid(),uid,uidValidity:validity,expectedMessageId:messageIdSchema,expectedFrom:address,
  subject:z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/),
  body:z.string().min(1).max(12000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$/),
  basis:z.string().trim().min(10).max(500)
});
export type ReplyPrepareInput=z.infer<typeof replyPrepareInputSchema>;
export const replySourceSchema=z.strictObject({
  uid,uidValidity:validity,subject:z.string().max(500),
  from:z.array(address).length(1),messageId:messageIdSchema,inReplyTo:messageIdSchema
});
export const replyThreadSchema=z.strictObject({
  replyId:replyIdSchema,originalDraftId:z.uuid(),originalDigest:hex,
  originalRecipient:address,originalMessageId:messageIdSchema,incomingMessageId:messageIdSchema,uid,uidValidity:validity
});
export type ReplyThread=z.infer<typeof replyThreadSchema>;
export function replyHeaders(raw:unknown){
  const t=replyThreadSchema.parse(raw);
  if(t.incomingMessageId.toLowerCase()===t.originalMessageId.toLowerCase())throw Error('Invalid reply thread');
  return {inReplyTo:t.incomingMessageId,references:[t.originalMessageId,t.incomingMessageId]};
}
export const addressDomain=(value:string)=>address.parse(value).split('@')[1].toLowerCase();
