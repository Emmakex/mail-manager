// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { lstatSync,readFileSync } from 'node:fs';
import * as z from 'zod/v4';
export const replyIdSchema=z.string().regex(/^REP-[0-9]{4,12}$/);
export const messageIdSchema=z.string().max(500).regex(/^<[A-Za-z0-9._%+=!#import {addressDomain,replyPrepareInputSchema,replySourceSchema,replyThreadSchema,replyHeaders,type ReplyThread} from './reply-contract.ts';'*^~-]{1,250}@[A-Za-z0-9.-]{1,240}>$/);
const address=z.email().max(254).regex(/^[^\s,;<>]+$/);
const uid=z.number().int().min(1).max(4294967295);
const validity=z.string().regex(/^[1-9][0-9]{0,9}$/);
const hex=z.string().regex(/^[a-f0-9]{64}$/);
// Only the restricted, credentialed CRM bridge may use this internal input.
export const replyPrepareInputSchema=z.strictObject({
  brand:z.enum(['kairoseth','iaempleado','fliparas']),replyId:replyIdSchema,leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),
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

export const draftSchema=z.strictObject({
  brand:z.enum(['kairoseth','iaempleado','fliparas']),
  leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),
  to:z.email().max(254).regex(/^[^\s,;<>]+$/),
  subject:z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/),
  body:z.string().min(1).max(12000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$/),
  basis:z.string().trim().min(10).max(500),
  evidenceUrl:z.url().regex(/^https:\/\//)
});
export type DraftInput=z.infer<typeof draftSchema>;
export const persistedDraftPayloadSchema=draftSchema.extend({from:z.email(),thread:replyThreadSchema.optional()}).strict();
export type Draft=DraftInput&{id:string;from:string;digest:string;createdAt:number;thread?:ReplyThread};
type Status='prepared'|'sending'|'accepted'|'uncertain';
type Row={id:string;brand:string;lead_id:string;recipient_key:string;payload:string;digest:string;status:Status;message_id:string|null;updated_at:number;parent_id?:string;incoming_key?:string;reply_ref?:string};
export const hasReplyTable=(db:DatabaseSync)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reply_drafts'").get();
export function lookupDraftRow(db:DatabaseSync,id:string):{row:Row;table:'drafts'|'reply_drafts'}{
  z.uuid().parse(id);
  const first=db.prepare('SELECT * FROM drafts WHERE id=?').get(id) as Row|undefined;
  const reply=hasReplyTable(db)?db.prepare('SELECT * FROM reply_drafts WHERE id=?').get(id) as Row|undefined:undefined;
  if(first&&reply||!first&&!reply)throw Error('Draft unavailable');
  return first?{row:first,table:'drafts'}:{row:reply!,table:'reply_drafts'};
}
export const digest=(payload:unknown)=>createHash('sha256').update(JSON.stringify(payload)).digest('hex');
export const recipientKey=(address:string)=>z.email().parse(address).toLowerCase();
export const suppressionKey=(address:string)=>createHash('sha256').update(recipientKey(address)).digest('hex');
export const suppressionReason=z.enum(['opt-out','owner-block','complaint','invalid-address']);
export function makeDraft(input:DraftInput,from:string,now=Date.now()):Draft{
  const validated=draftSchema.parse(input);
  const payload={...validated,from:z.email().parse(from)};
  return {...payload,id:randomUUID(),digest:digest(payload),createdAt:now};
}
export function validateDraft(row:Row):Draft{
  const d=JSON.parse(row.payload) as Draft;
  const {id,digest:hash,createdAt,...payload}=d;
  const validated=persistedDraftPayloadSchema.parse(payload);
  if(validated.thread){
    const t=validated.thread;replyHeaders(t);
    if(row.parent_id!==t.originalDraftId||row.incoming_key!==t.incomingMessageId.toLowerCase()||row.reply_ref!==t.replyId)throw Error('Reply integrity failure');
  }else if(row.parent_id!==undefined||row.incoming_key!==undefined||row.reply_ref!==undefined)throw Error('Reply integrity failure');
  if(id!==row.id||d.brand!==row.brand||d.leadId!==row.lead_id||recipientKey(d.to)!==row.recipient_key||hash!==row.digest||digest(validated)!==hash||!Number.isSafeInteger(createdAt))throw Error('Draft integrity failure');
  return d;
}
// Parent and recipient restrictions are rechecked during review, claim and
// immediately before transport. The original first-contact row is unchanged.
export function assertDraftAllowed(db:DatabaseSync,d:Draft){
  const blocked=(address:string)=>!!db.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(address));
  if(blocked(d.to))throw Error('Recipient blocked');
  if(!d.thread)return;
  const t=d.thread;
  const original=db.prepare('SELECT * FROM drafts WHERE id=?').get(t.originalDraftId) as Row|undefined;
  if(!original||original.status!=='accepted'||original.message_id!==t.originalMessageId)throw Error('Original submission unavailable');
  const p=validateDraft(original);
  if(p.thread||p.digest!==t.originalDigest||p.brand!==d.brand||p.leadId!==d.leadId||p.from!==d.from||
    p.to!==t.originalRecipient||original.message_id!=='<'+p.id+'@'+p.from.split('@')[1]+'>'||
    addressDomain(p.to)!==addressDomain(d.to)||d.to.toLowerCase()===d.from.toLowerCase()||blocked(p.to))throw Error('Reply not eligible');
  if(db.prepare('SELECT 1 FROM drafts WHERE recipient_key=? AND lead_id<>?').get(recipientKey(d.to),d.leadId)||
    (hasReplyTable(db)&&db.prepare('SELECT 1 FROM reply_drafts WHERE recipient_key=? AND lead_id<>?').get(recipientKey(d.to),d.leadId)))throw Error('Recipient reserved for another lead');
}
export class Outbox{
  db:DatabaseSync;
  constructor(path:string){
    this.db=new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,brand TEXT NOT NULL,lead_id TEXT NOT NULL UNIQUE,recipient_key TEXT NOT NULL UNIQUE,payload TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('prepared','sending','accepted','uncertain')),message_id TEXT,updated_at INTEGER NOT NULL,UNIQUE(brand,lead_id)); CREATE TABLE IF NOT EXISTS suppression(recipient_hash TEXT PRIMARY KEY,reason TEXT NOT NULL CHECK(reason IN ('opt-out','owner-block','complaint','invalid-address')),created_at INTEGER NOT NULL);");
  }
  close(){this.db.close();}
  suppress(address:string,reason:unknown){
    const key=suppressionKey(address);
    const category=suppressionReason.parse(reason);
    const result=this.db.prepare('INSERT INTO suppression(recipient_hash,reason,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(key,category,Date.now());
    return {blocked:true,created:result.changes===1};
  }
  isSuppressed(address:string){
    return !!this.db.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(address));
  }
  row(id:string):Row{return lookupDraftRow(this.db,id).row;}
  assertAllowed(d:Draft){assertDraftAllowed(this.db,d);}
  prepare(input:DraftInput,from:string){
    const d=makeDraft(input,from);
    // Serialize the suppression check and reservation against other SQLite writers.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(this.isSuppressed(d.to))throw Error('Recipient blocked');
      if(hasReplyTable(this.db)&&this.db.prepare('SELECT 1 FROM reply_drafts WHERE recipient_key=? AND lead_id<>?').get(recipientKey(d.to),d.leadId))throw Error('Recipient already reserved');
      this.db.prepare("INSERT INTO drafts(id,brand,lead_id,recipient_key,payload,digest,status,updated_at) VALUES(?,?,?,?,?,?,'prepared',?) ON CONFLICT DO NOTHING").run(d.id,d.brand,d.leadId,recipientKey(d.to),JSON.stringify(d),d.digest,d.createdAt);
      const row=this.db.prepare('SELECT * FROM drafts WHERE brand=? AND lead_id=?').get(d.brand,d.leadId) as Row;
      if(!row||row.digest!==d.digest)throw Error('Lead or recipient already reserved; owner review required');
      const saved=validateDraft(row);
      const result={id:saved.id,digest:saved.digest,brand:saved.brand,leadId:saved.leadId,status:row.status,createdAt:saved.createdAt};
      this.db.exec('COMMIT');
      return result;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  // Trusted bridge input plus the envelope re-read from the exact IMAP mailbox.
  // This method never approves or dispatches. Duplicate inbound IDs are
  // rejected permanently (including after restart or uncertain transport).
  prepareReply(raw:unknown,from:string,source:unknown){
    const input=replyPrepareInputSchema.parse(raw),mail=replySourceSchema.parse(source);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const original=this.db.prepare('SELECT * FROM drafts WHERE id=?').get(input.originalId) as Row|undefined;
      if(!original||original.status!=='accepted'||!original.message_id)throw Error('Accepted first contact required');
      const p=validateDraft(original),sender=z.email().parse(from);
      const expectedSubject='Re: '+p.subject;
      if(p.brand!==input.brand||p.leadId!==input.leadId||p.from!==sender||
        input.uid!==mail.uid||input.uidValidity!==mail.uidValidity||
        mail.messageId!==input.expectedMessageId||mail.from[0]!==input.expectedFrom||
        mail.inReplyTo!==original.message_id||mail.messageId.toLowerCase()===original.message_id.toLowerCase()||
        !/^re:\s*/i.test(mail.subject)||mail.subject.replace(/^re:\s*/i,'')!==p.subject||
        input.subject!==expectedSubject||addressDomain(mail.from[0])!==addressDomain(p.to))throw Error('Reply source mismatch');
      const thread=replyThreadSchema.parse({replyId:input.replyId,originalDraftId:p.id,originalDigest:p.digest,
        originalRecipient:p.to,originalMessageId:original.message_id,incomingMessageId:mail.messageId,
        uid:mail.uid,uidValidity:mail.uidValidity});
      const payload=persistedDraftPayloadSchema.parse({brand:p.brand,leadId:p.leadId,to:mail.from[0],subject:input.subject,
        body:input.body,basis:input.basis,evidenceUrl:p.evidenceUrl,from:sender,thread});
      const d:Draft={...payload,id:randomUUID(),digest:digest(payload),createdAt:Date.now()};
      assertDraftAllowed(this.db,d);
      this.db.exec("CREATE TABLE IF NOT EXISTS reply_drafts(id TEXT PRIMARY KEY,brand TEXT NOT NULL,lead_id TEXT NOT NULL,recipient_key TEXT NOT NULL,parent_id TEXT NOT NULL,incoming_key TEXT NOT NULL UNIQUE,reply_ref TEXT NOT NULL UNIQUE,payload TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('prepared','sending','accepted','uncertain')),message_id TEXT,updated_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS reply_drafts_recipient ON reply_drafts(recipient_key);");
      this.db.prepare("INSERT INTO reply_drafts(id,brand,lead_id,recipient_key,parent_id,incoming_key,reply_ref,payload,digest,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'prepared',?)")
        .run(d.id,d.brand,d.leadId,recipientKey(d.to),thread.originalDraftId,thread.incomingMessageId.toLowerCase(),thread.replyId,JSON.stringify(d),d.digest,d.createdAt);
      const saved=validateDraft(this.row(d.id));
      this.db.exec('COMMIT');
      return {id:saved.id,digest:saved.digest,brand:saved.brand,leadId:saved.leadId,replyId:thread.replyId,status:'prepared' as const,createdAt:saved.createdAt};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  draft(id:string){return validateDraft(this.row(id));}
  receipt(id:string){
    const row=this.row(id);
    return {id:row.id,brand:row.brand,leadId:row.lead_id,status:row.status,messageId:row.message_id,updatedAt:row.updated_at,deliveryConfirmed:false};
  }
  claim(id:string,hash:string){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const {row,table}=lookupDraftRow(this.db,id),d=validateDraft(row);
      if(d.digest!==hash)throw Error('Approval does not match draft');
      assertDraftAllowed(this.db,d);
      const messageId='<'+d.id+'@'+d.from.split('@')[1]+'>';
      const result=this.db.prepare("UPDATE "+table+" SET status='sending',message_id=?,updated_at=? WHERE id=? AND digest=? AND status='prepared' AND message_id IS NULL AND NOT EXISTS (SELECT 1 FROM suppression WHERE recipient_hash=?)").run(messageId,Date.now(),id,hash,suppressionKey(d.to));
      if(result.changes!==1)throw Error('Draft already claimed; never retry automatically');
      this.db.exec('COMMIT');
      return {draft:d,messageId};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  finish(id:string,status:'accepted'|'uncertain'){
    const {table}=lookupDraftRow(this.db,id);
    const result=this.db.prepare("UPDATE "+table+" SET status=?,updated_at=? WHERE id=? AND status='sending'").run(status,Date.now(),id);
    if(result.changes!==1)throw Error('Receipt state unavailable');
    return this.receipt(id);
  }
}
export const approvalSchema=z.strictObject({id:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.number().int().positive()});
export function checkApproval(raw:unknown,id:string,hash:string,now=Date.now()){
  const a=approvalSchema.parse(raw);
  if(a.id!==id||a.digest!==hash||a.expiresAt<=now||a.expiresAt>now+86400000)throw Error('Approval absent, expired or mismatched');
  return a;
}
export function readOwnerApproval(dir:string,id:string,hash:string){
  z.uuid().parse(id);
  const parent=lstatSync(dir);
  if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o022)!==0)throw Error('Unsafe approval directory');
  const path=dir+'/'+id+'.json';
  const file=lstatSync(path);
  if(!file.isFile()||file.uid!==0||(file.mode&0o022)!==0||file.size>2048)throw Error('Unsafe approval file');
  return checkApproval(JSON.parse(readFileSync(path,'utf8')),id,hash);
}
export async function executeApproved(outbox:Outbox,id:string,hash:string,opts:{
  enabled:boolean;verify:()=>void;send:(d:Draft,messageId:string)=>Promise<boolean>;ownerReply?:boolean
}){
  if(!opts.enabled||outbox.draft(id).thread&&opts.ownerReply!==true)throw Error('Sending disabled');
  opts.verify();
  const {draft,messageId}=outbox.claim(id,hash);
  try{
    // A block recorded after claim but before transport must prevent submission.
    // Once SMTP starts, no database transaction can retract it.
    outbox.assertAllowed(draft);
    const accepted=await opts.send(draft,messageId);
    return outbox.finish(id,accepted?'accepted':'uncertain');
  }catch{
    return outbox.finish(id,'uncertain');
  }
}
