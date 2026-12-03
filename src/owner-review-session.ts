// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// In-memory private portal sessions. Issue ONLY from independently verified
// provider output, never from browser/CRM fields. Restart logs everyone out.
import {randomBytes} from 'node:crypto';
import * as z from 'zod/v4';
import type {VerifiedSession} from './owner-review-controller.ts';
export const OWNER_COOKIE='__Host-mm-owner';
const SESSION_TTL_MS=15*60*1000;
const MAX_SESSIONS=8;
const identitySchema=z.strictObject({subject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
 authenticatedAt:z.number().int().positive(),expiresAt:z.number().int().positive()});

export class OwnerSessions{
 private readonly sessions=new Map<string,VerifiedSession>();
 private readonly expectedOwner:string;
 private readonly clock:()=>number;
 private readonly revokeReviews:(id:string)=>void;
 constructor(expectedOwner:string,revokeReviews:(id:string)=>void,clock=Date.now){
  this.expectedOwner=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(expectedOwner);
  this.clock=clock;this.revokeReviews=revokeReviews;
 }
 private now(){const n=this.clock();if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid clock');return n;}
 private prune(now:number){
  for(const [id,s] of this.sessions)if(s.expiresAt<=now){this.sessions.delete(id);this.revokeReviews(id);}
 }
 // Rotate after successful verified login. Preserve provider auth_time.
 issue(verifiedIdentity:unknown){
  const i=identitySchema.parse(verifiedIdentity),now=this.now();
  if(i.subject!==this.expectedOwner||i.authenticatedAt>now||i.expiresAt<=now)throw Error('Owner identity invalid');
  this.prune(now);
  // Only one owner; a new successful login revokes every prior session.
  for(const id of this.sessions.keys()){this.sessions.delete(id);this.revokeReviews(id);}
  if(this.sessions.size>=MAX_SESSIONS)throw Error('Session limit');
  const sessionId=randomBytes(32).toString('base64url');
  const s={subject:i.subject,sessionId,authenticatedAt:i.authenticatedAt,expiresAt:Math.min(i.expiresAt,now+SESSION_TTL_MS)};
  this.sessions.set(sessionId,s);
  const maxAge=Math.floor((s.expiresAt-now)/1000);
  return {cookie:OWNER_COOKIE+'='+sessionId+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+maxAge};
 }
 resolve(cookieHeader:unknown):VerifiedSession{
  const now=this.now();this.prune(now);
  if(typeof cookieHeader!=='string'||cookieHeader.length>4096)throw Error('Owner login required');
  const matches=cookieHeader.split(';').map(x=>x.trim()).filter(x=>x.startsWith(OWNER_COOKIE+'='));
  if(matches.length!==1)throw Error('Owner login required');
  const token=matches[0].slice(OWNER_COOKIE.length+1);
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw Error('Owner login required');
  const s=this.sessions.get(token);
  if(!s)throw Error('Owner login required');
  return {...s};
 }
 // Call only from an authenticated same-origin, CSRF-checked logout handler.
 revoke(cookieHeader:unknown){
  const s=this.resolve(cookieHeader);
  this.sessions.delete(s.sessionId);this.revokeReviews(s.sessionId);
  return OWNER_COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
 }
}
