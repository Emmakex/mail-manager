// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// One exact owner-authorized reviewed delivery attempt. No MCP registration,
// HTTP, raw addresses, paths, attachments or caller-selected SMTP settings.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';
import {reviewedSchema,approvedPresentation,type ReviewedApproval,type Presentation} from './reviewed-send.ts';
import {executeApproved,type Outbox,type Draft} from './outbox.ts';
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const grantSchema=z.strictObject({purpose:z.literal('owner-reviewed-dispatch-v1'),manifest:reviewedSchema,
  issuedAt:z.number().int().nonnegative(),expiresAt:z.number().int().positive()});
const envelopeSchema=z.strictObject({grant:grantSchema,mac:hex});
const deny=()=>Error('Dispatch not confirmed; inspect exact receipt before any further action.');
export const dispatchCommitment=(manifest:unknown)=>createHash('sha256').update(JSON.stringify(reviewedSchema.parse(manifest))).digest('hex');
function mac(raw:z.infer<typeof grantSchema>,key:Buffer){
  if(key.length!==32)throw deny();
  return createHmac('sha256',key).update(JSON.stringify(raw)).digest();
}
export function signOwnerDispatch(manifest:unknown,key:Buffer,now=Date.now(),sessionDeadline=now+60000){
  const m=reviewedSchema.parse(manifest),grant=grantSchema.parse({purpose:'owner-reviewed-dispatch-v1',manifest:m,issuedAt:now,expiresAt:Math.min(now+60000,m.expiresAt,sessionDeadline)});
  if(grant.expiresAt<=now)throw deny();
  return {grant,mac:mac(grant,key).toString('hex')};
}
export function verifyOwnerDispatch(raw:unknown,key:Buffer,now=Date.now()){
  const e=envelopeSchema.parse(raw),g=e.grant;
  if(!Number.isSafeInteger(now)||g.issuedAt>now||g.expiresAt<=now||g.expiresAt>g.issuedAt+60000||g.expiresAt>g.manifest.expiresAt||
    !timingSafeEqual(mac(g,key),Buffer.from(e.mac,'hex')))throw deny();
  return g;
}
export interface OwnerDispatchTransport{
  // Resolve only the configured mailbox for the authoritative draft.
  assertSender(draft:Draft):void;
  readManifest(id:string):unknown;
  readPdf(id:string):Buffer;
  // Optional durable commercial reservation after verification, before claim.
  reserve?(draft:Draft,manifest:ReviewedApproval):void;
  send(draft:Draft,messageId:string,presentation:Presentation):Promise<boolean>;
}
export async function executeOwnerDispatch(box:Outbox,raw:unknown,key:Buffer,transport:OwnerDispatchTransport,enabled:boolean,clock=Date.now){
  if(!enabled)throw deny();
  const g=verifyOwnerDispatch(raw,key,clock()),m=g.manifest;
  const draft=box.draft(m.id);
  if(draft.digest!==m.digest||box.receipt(m.id).status!=='prepared'||box.isSuppressed(draft.to))throw deny();
  transport.assertSender(draft);
  let bytes:Buffer|undefined,presentation:Presentation|undefined;
  try{
    return await executeApproved(box,m.id,m.digest,{
      enabled:true,ownerReply:true,
      verify(){
        verifyOwnerDispatch(raw,key,clock());
        const manifest=reviewedSchema.parse(transport.readManifest(m.id));
        if(dispatchCommitment(manifest)!==dispatchCommitment(m))throw deny();
        presentation=approvedPresentation(manifest,draft,()=>{bytes=transport.readPdf(m.id);return bytes;},clock());
        transport.reserve?.(draft,manifest);
      },
      async send(d,messageId){
        // Claim is durable before transport. Any failure here remains
        // uncertain and must not be retried, even if SMTP did not start.
        verifyOwnerDispatch(raw,key,clock());
        if(!presentation||d.id!==draft.id||d.digest!==draft.digest)throw deny();
        return transport.send(d,messageId,presentation);
      }
    });
  }finally{bytes?.fill(0);}
}
export type OwnerDispatchEnvelope=ReturnType<typeof signOwnerDispatch>;
export const ownerDispatchReceiptSchema=z.strictObject({id:z.uuid(),brand:z.enum(['kairoseth','iaempleado','fliparas']),
  leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),status:z.enum(['accepted','uncertain']),messageId:z.string().min(1).max(512),
  updatedAt:z.number().int().nonnegative(),deliveryConfirmed:z.literal(false)});
