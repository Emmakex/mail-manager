// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Isolated review controller. No HTTP listener, Google login, storage publication or SMTP.
// Trusted server adapter MUST supply a verified, revocable owner session,
// real read-only outbox and verified Drive bytes, never accept them from HTTP.
import {randomBytes,randomUUID,timingSafeEqual,sign} from 'node:crypto';
import type {KeyObject} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import * as z from 'zod/v4';
import {validateDraft,suppressionKey} from './outbox.ts';
import {validatePdf,reviewedSchema} from './reviewed-send.ts';
import type {ReviewedApproval} from './reviewed-send.ts';
import {reviewPage} from './owner-review-page.ts';
import {ownerGrantSchema,ownerGrantBytes,GRANT_TTL_MS} from './owner-review-grant.ts';
import type {OwnerGrant} from './owner-review-grant.ts';

export const REVIEW_TTL_MS=10*60*1000;
export const FRESH_AUTH_MS=5*60*1000;
const MAX_PENDING=8;
const sessionSchema=z.strictObject({
  subject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  sessionId:z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  authenticatedAt:z.number().int().positive(),
  expiresAt:z.number().int().positive()
});
export type VerifiedSession=z.infer<typeof sessionSchema>;
type Attachment=NonNullable<ReviewedApproval['attachment']>;
type Pending={owner:string;sessionId:string;csrf:string;draftId:string;digest:string;
  attachment:Attachment|null;pdf:Buffer;expiresAt:number;downloaded:boolean};
const approveSchema=z.strictObject({csrf:z.string().regex(/^[A-Za-z0-9_-]{43}$/),confirm:z.literal('yes')});
const rejectSchema=z.strictObject({csrf:z.string().regex(/^[A-Za-z0-9_-]{43}$/)});
function same(a:string,b:string){
  const aa=Buffer.from(a),bb=Buffer.from(b);
  return aa.length===bb.length&&timingSafeEqual(aa,bb);
}
export class OwnerReviewController{
  private readonly pending=new Map<string,Pending>();
  private readonly origin:string;
  private readonly config:Readonly<{
    origin:string;expectedOwner:string;signingKey:KeyObject;outbox:DatabaseSync;
    clock?:()=>number;
  }>;
  constructor(config:OwnerReviewController['config']){
    this.config=Object.freeze({...config});
    const u=new URL(config.origin);
    if(u.protocol!=='https:'||u.origin!==config.origin||!config.expectedOwner.match(/^[A-Za-z0-9_-]{1,128}$/)||
      config.signingKey.type!=='private'||config.signingKey.asymmetricKeyType!=='ed25519')
      throw Error('Invalid trusted owner configuration');
    this.origin=u.origin;
  }
  private now(){
    const n=(this.config.clock??Date.now)();
    if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid server clock');
    return n;
  }
  private owner(raw:VerifiedSession,now:number,fresh=false){
    const s=sessionSchema.parse(raw);
    if(s.subject!==this.config.expectedOwner||s.expiresAt<=now||s.authenticatedAt>now||
      (fresh&&now-s.authenticatedAt>FRESH_AUTH_MS))
      throw Error('Owner session invalid or reauthentication required');
    return s;
  }
  private draft(id:string){
    const row=this.config.outbox.prepare('SELECT * FROM drafts WHERE id=?').get(z.uuid().parse(id));
    if(!row||row.status!=='prepared')throw Error('Draft unavailable');
    const d=validateDraft(row as Parameters<typeof validateDraft>[0]);
    if(this.config.outbox.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(d.to)))
      throw Error('Recipient blocked');
    return d;
  }
  private prune(now:number){
    for(const [id,p] of this.pending)if(p.expiresAt<=now)this.pending.delete(id);
  }
  private get(id:string,session:VerifiedSession,now:number){
    const s=this.owner(session,now);
    this.prune(now);
    const p=this.pending.get(z.uuid().parse(id));
    if(!p||p.owner!==s.subject||!same(p.sessionId,s.sessionId))throw Error('Review unavailable');
    return p;
  }
  // Creating a review does not approve it. Exact PDF bytes are retained only
  // in bounded process memory. Restart discards pending reviews safely.
  open(session:VerifiedSession,draftId:string,attachment:Attachment|null,pdf:Buffer){
    const now=this.now(),s=this.owner(session,now),d=this.draft(draftId);
    this.prune(now);
    if(this.pending.size>=MAX_PENDING||[...this.pending.values()].some(p=>p.draftId===d.id))
      throw Error('Review already pending or capacity reached');
    const a=reviewedSchema.shape.attachment.unwrap().nullable().parse(attachment);
    if(a)validatePdf(pdf,a);
    else if(pdf.length!==0)throw Error('Unexpected attachment bytes');
    const copy=Buffer.from(pdf);
    const reviewId=randomUUID(),csrf=randomBytes(32).toString('base64url');
    const page=reviewPage(d,a,copy,{reviewId,csrf});
    this.pending.set(reviewId,{owner:s.subject,sessionId:s.sessionId,csrf,draftId:d.id,
      digest:d.digest,attachment:a,pdf:copy,expiresAt:Math.min(now+REVIEW_TTL_MS,s.expiresAt),downloaded:false});
    return {reviewId,...page};
  }
  document(session:VerifiedSession,reviewId:string){
    const p=this.get(reviewId,session,this.now()),d=this.draft(p.draftId);
    if(d.digest!==p.digest)throw Error('Draft changed');
    if(!p.attachment)throw Error('Review has no attachment');
    validatePdf(p.pdf,p.attachment);
    p.downloaded=true;
    return {bytes:Buffer.from(p.pdf),headers:{
      'Content-Type':'application/pdf',
      'Content-Disposition':'attachment; filename="'+p.attachment.filename+'"',
      'Content-Length':String(p.attachment.size),
      'Cache-Control':'no-store, private',
      'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'none'; sandbox"
    }};
  }
  decide(session:VerifiedSession,reviewId:string,request:{
    method:string;origin:string;action:'approve'|'reject';body:unknown
  }):{decision:'rejected'}|{decision:'grant';grant:OwnerGrant;signature:string;pdf:Buffer}{
    const now=this.now(),p=this.get(reviewId,session,now);
    if(request.method!=='POST'||request.origin!==this.origin||
      (request.action!=='approve'&&request.action!=='reject'))throw Error('Invalid review request');
    const body=(request.action==='approve'?approveSchema:rejectSchema).parse(request.body);
    if(!same(body.csrf,p.csrf))throw Error('Invalid review challenge');
    if(request.action==='reject'){this.pending.delete(reviewId);return {decision:'rejected'};}
    this.owner(session,now,true);
    if(p.attachment&&!p.downloaded)throw Error('Obtain the exact document before approval');
    const d=this.draft(p.draftId);
    if(d.digest!==p.digest)throw Error('Draft changed');
    if(p.attachment)validatePdf(p.pdf,p.attachment);
    else if(p.pdf.length!==0)throw Error('Unexpected attachment bytes');
    const grant=ownerGrantSchema.parse({version:1,audience:'mail-manager-reviewed-broker',
      ownerSubject:p.owner,nonce:reviewId,draftId:d.id,draftDigest:d.digest,
      reviewedAt:now,expiresAt:now+GRANT_TTL_MS,attachment:p.attachment});
    // Consume before signing. Failure is closed, no silent reuse.
    this.pending.delete(reviewId);
    const signature=sign(null,ownerGrantBytes(grant),this.config.signingKey).toString('base64url');
    return {decision:'grant',grant,signature,pdf:Buffer.from(p.pdf)};
  }
  revoke(sessionId:string){
    for(const [id,p] of this.pending)if(same(p.sessionId,sessionId))this.pending.delete(id);
  }
}
// Do not expose grant/signature/PDF to the browser or CRM. The trusted adapter
// must pass them directly to the broker over its private authenticated channel.
// A download records a retrieval request, not proof of human reading.
// Durable duplicate protection is enforced separately by OwnerReviewLedger.
