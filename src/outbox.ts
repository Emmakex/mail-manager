// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { lstatSync,readFileSync } from 'node:fs';
import * as z from 'zod/v4';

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
export type Draft=DraftInput&{id:string;from:string;digest:string;createdAt:number};
type Status='prepared'|'sending'|'accepted'|'uncertain';
type Row={id:string;brand:string;lead_id:string;recipient_key:string;payload:string;digest:string;status:Status;message_id:string|null;updated_at:number};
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
  const validated={...draftSchema.parse(Object.fromEntries(Object.entries(payload).filter(([k])=>k!=='from'))),from:z.email().parse(payload.from)};
  if(id!==row.id||d.brand!==row.brand||d.leadId!==row.lead_id||recipientKey(d.to)!==row.recipient_key||hash!==row.digest||digest(validated)!==hash||!Number.isSafeInteger(createdAt))throw Error('Draft integrity failure');
  return d;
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
  row(id:string):Row{
    const row=this.db.prepare('SELECT * FROM drafts WHERE id=?').get(id) as Row|undefined;
    if(!row)throw Error('Draft unavailable');
    return row;
  }
  prepare(input:DraftInput,from:string){
    const d=makeDraft(input,from);
    // Serialize the suppression check and reservation against other SQLite writers.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(this.isSuppressed(d.to))throw Error('Recipient blocked');
      this.db.prepare("INSERT INTO drafts(id,brand,lead_id,recipient_key,payload,digest,status,updated_at) VALUES(?,?,?,?,?,?,'prepared',?) ON CONFLICT DO NOTHING").run(d.id,d.brand,d.leadId,recipientKey(d.to),JSON.stringify(d),d.digest,d.createdAt);
      const row=this.db.prepare('SELECT * FROM drafts WHERE brand=? AND lead_id=?').get(d.brand,d.leadId) as Row;
      if(!row||row.digest!==d.digest)throw Error('Lead or recipient already reserved; owner review required');
      const saved=validateDraft(row);
      const result={id:saved.id,digest:saved.digest,brand:saved.brand,leadId:saved.leadId,status:row.status,createdAt:saved.createdAt};
      this.db.exec('COMMIT');
      return result;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  draft(id:string){return validateDraft(this.row(id));}
  receipt(id:string){
    const row=this.row(id);
    return {id:row.id,brand:row.brand,leadId:row.lead_id,status:row.status,messageId:row.message_id,updatedAt:row.updated_at,deliveryConfirmed:false};
  }
  claim(id:string,hash:string){
    const d=this.draft(id);
    if(d.digest!==hash)throw Error('Approval does not match draft');
    const messageId='<'+d.id+'@'+d.from.split('@')[1]+'>';
    const result=this.db.prepare("UPDATE drafts SET status='sending',message_id=?,updated_at=? WHERE id=? AND digest=? AND status='prepared' AND NOT EXISTS (SELECT 1 FROM suppression WHERE recipient_hash=?)").run(messageId,Date.now(),id,hash,suppressionKey(d.to));
    if(result.changes!==1)throw Error('Draft already claimed; never retry automatically');
    return {draft:d,messageId};
  }
  finish(id:string,status:'accepted'|'uncertain'){
    const result=this.db.prepare("UPDATE drafts SET status=?,updated_at=? WHERE id=? AND status='sending'").run(status,Date.now(),id);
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
  enabled:boolean;verify:()=>void;send:(d:Draft,messageId:string)=>Promise<boolean>
}){
  if(!opts.enabled)throw Error('Sending disabled');
  opts.verify();
  const {draft,messageId}=outbox.claim(id,hash);
  try{
    // A block recorded after claim but before transport must prevent submission.
    // Once SMTP starts, no database transaction can retract it.
    if(outbox.isSuppressed(draft.to))return outbox.finish(id,'uncertain');
    const accepted=await opts.send(draft,messageId);
    return outbox.finish(id,accepted?'accepted':'uncertain');
  }catch{
    return outbox.finish(id,'uncertain');
  }
}
