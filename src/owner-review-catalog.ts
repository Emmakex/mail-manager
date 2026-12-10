// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only selection from actual outbox and a trusted private document catalog.
// Browser inputs can select a prepared UUID/catalog key, not supply message or file paths.
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {validateDraft,suppressionKey} from './outbox.ts';
import {reviewedSchema,validatePdf,MAX_PDF} from './reviewed-send.ts';
const key=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine(k=>k!=='none');
const refSchema=z.strictObject({key,label:z.string().min(1).max(100),
 file_id:z.string().regex(/^[A-Za-z0-9_-]{10,150}$/),
 filename:reviewedSchema.shape.attachment.unwrap().shape.filename,
 sha256:z.string().regex(/^[a-f0-9]{64}$/),size:z.number().int().min(5).max(MAX_PDF)});
export type CatalogDocument=z.infer<typeof refSchema>;
export class OwnerCatalog{
 private readonly outbox:DatabaseSync;
 private readonly refs:CatalogDocument[];
 private readonly fetch:(ref:Omit<CatalogDocument,'key'|'label'>)=>Promise<Buffer>;
 constructor(outbox:DatabaseSync,raw:unknown,fetch:(ref:Omit<CatalogDocument,'key'|'label'>)=>Promise<Buffer>){
  this.outbox=outbox;this.refs=z.array(refSchema).max(100).parse(raw);this.fetch=fetch;
  if(new Set(this.refs.map(r=>r.key)).size!==this.refs.length)throw Error('Duplicate document key');
 }
 private draft(row:unknown){
  const d=validateDraft(row as Parameters<typeof validateDraft>[0]);
  if(this.outbox.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(d.to)))throw Error('Recipient blocked');
  return d;
 }
 list(){
  const rows=this.outbox.prepare("SELECT * FROM drafts WHERE status='prepared' ORDER BY updated_at DESC LIMIT 100").all();
  const drafts=rows.flatMap(row=>{try{const d=this.draft(row);return [{id:d.id,brand:d.brand,leadId:d.leadId,to:d.to,subject:d.subject}];}catch{return [];}});
  return {drafts,documents:this.refs.map(r=>({key:r.key,label:r.label,filename:r.filename,size:r.size}))};
 }
 async resolve(id:string,selection:string){
  const row=this.outbox.prepare("SELECT * FROM drafts WHERE id=? AND status='prepared'").get(z.uuid().parse(id));
  if(!row)throw Error('Draft unavailable');
  this.draft(row);
  if(selection==='none')return {attachment:null,pdf:Buffer.alloc(0)};
  const r=this.refs.find(x=>x.key===key.parse(selection));
  if(!r)throw Error('Document unavailable');
  const {filename,sha256,size,file_id}=r;
  const attachment={filename,sha256,size};
  const pdf=await this.fetch({file_id,filename,sha256,size});
  validatePdf(pdf,attachment);
  return {attachment,pdf};
 }
}
