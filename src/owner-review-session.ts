// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Independent browser owner authentication. Never accept MCP OAuth as login.
// Single-process candidate; restart invalidates sessions. No SMTP or approval writes.
import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';

const hex=z.string().regex(/^[a-f0-9]{64}$/);
const verifierSchema=z.strictObject({salt:hex,digest:z.string().regex(/^[a-f0-9]{128}$/)});
export type OwnerVerifier=Readonly<z.infer<typeof verifierSchema>>;
const LOGIN_WINDOW=5*60*1000,SESSION_TTL=10*60*1000,CSRF_TTL=5*60*1000;
const random=()=>randomBytes(32).toString('hex');
const digest=(token:string)=>createHash('sha256').update(token,'utf8').digest();
const valid=(value:unknown):value is string=>hex.safeParse(value).success;

export function parseOwnerVerifier(raw:unknown):OwnerVerifier{
  return Object.freeze(verifierSchema.parse(raw));
}
async function derive(password:string,salt:string):Promise<Buffer>{
  return new Promise((resolve,reject)=>scrypt(password,Buffer.from(salt,'hex'),64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(err,key)=>err?reject(err):resolve(key)));
}
export async function makeOwnerVerifier(password:string):Promise<OwnerVerifier>{
  const secret=hex.parse(password),salt=random(),key=await derive(secret,salt);
  try{return parseOwnerVerifier({salt,digest:key.toString('hex')});}finally{key.fill(0);}
}
export async function verifyOwnerPassword(verifier:OwnerVerifier,password:unknown):Promise<boolean>{
  const parsed=parseOwnerVerifier(verifier);
  if(!valid(password))return false;
  const key=await derive(password,parsed.salt);
  try{return timingSafeEqual(key,Buffer.from(parsed.digest,'hex'));}finally{key.fill(0);}
}
const bindingSchema=z.discriminatedUnion('purpose',[
  z.strictObject({purpose:z.literal('begin'),draftId:z.uuid()}),
  z.strictObject({purpose:z.literal('decide'),decision:z.enum(['approve','reject']),planId:hex,draftId:z.uuid(),digest:hex}),
  z.strictObject({purpose:z.literal('pdf-lab-decide'),decision:z.enum(['approve','reject']),reviewId:hex,commitment:hex}),
  z.strictObject({purpose:z.literal('pdf-pilot-decide'),decision:z.enum(['approve','reject']),reviewId:hex,commitment:hex}),
  z.strictObject({purpose:z.literal('pdf-storage-begin'),reviewId:hex}),
  z.strictObject({purpose:z.literal('pdf-storage-decide'),decision:z.enum(['approve','reject']),reviewId:hex,commitment:hex}),
  z.strictObject({purpose:z.literal('pdf-destination-decide'),reviewId:hex,planDigest:hex,address:z.string().min(7).max(15)}),
  z.strictObject({purpose:z.literal('pdf-mail-decide'),planId:hex,bindingDigest:hex,decision:z.enum(['approve','reject'])}),
  z.strictObject({purpose:z.literal('mail-dispatch'),planId:hex,commitment:hex}),
  z.strictObject({purpose:z.literal('logout')})
]);
export type OwnerAction=z.infer<typeof bindingSchema>;
const canonical=(raw:unknown)=>JSON.stringify(bindingSchema.parse(raw));
type Challenge={hash:Buffer;binding:string;deadline:number};
type Session={hash:Buffer;deadline:number;challenges?:Challenge[]};

export class OwnerSessions{
  #session?:Session;
  #attempts:number[]=[];
  #busy=false;
  readonly #verify:(password:string)=>Promise<boolean>;
  readonly #now:()=>number;
  readonly #budget?:(now:number)=>boolean;
  constructor(verify:(password:string)=>Promise<boolean>,now=Date.now,budget?:(now:number)=>boolean){
    this.#verify=verify;this.#now=now;this.#budget=budget;
  }
  async login(password:unknown):Promise<string|null>{
    const now=this.#now();
    this.#attempts=this.#attempts.filter(t=>t>now-LOGIN_WINDOW);
    // Global budget for one owner, not attacker-controlled IP headers.
    if(this.#busy||this.#attempts.length>=5)return null;
    // Persistent production budget is charged before verification, even on
    // malformed attempts. Failure to access its DB is a fail-closed error.
    if(this.#budget&&!this.#budget(now))return null;
    this.#attempts.push(now);
    if(!valid(password))return null;
    this.#busy=true;
    try{
      if(!await this.#verify(password))return null;
      const token=random();
      this.#session={hash:digest(token),deadline:this.#now()+SESSION_TTL};
      this.#attempts=[];
      return token;
    }finally{this.#busy=false;}
  }
  #get(token:unknown):Session|null{
    const session=this.#session;
    if(!session||!valid(token)||session.deadline<=this.#now()||!timingSafeEqual(session.hash,digest(token)))return null;
    return session;
  }
  authenticated(token:unknown):boolean{return this.#get(token)!==null;}
  #issue(token:unknown,actions:OwnerAction[],expiresAt?:number):string[]{
    const s=this.#get(token),now=this.#now();
    if(!s||expiresAt!==undefined&&(!Number.isSafeInteger(expiresAt)||expiresAt<=now))throw Error('Owner action unavailable');
    const deadline=Math.min(s.deadline,now+CSRF_TTL,expiresAt??Number.MAX_SAFE_INTEGER);
    const entries=actions.map(action=>{const csrf=random();return {csrf,challenge:{hash:digest(csrf),binding:canonical(action),deadline}};});
    s.challenges=entries.map(e=>e.challenge);
    return entries.map(e=>e.csrf);
  }
  issue(token:unknown,action:OwnerAction,expiresAt?:number):string{
    return this.#issue(token,[action],expiresAt)[0];
  }
  issueReview(token:unknown,ref:{planId:string;draftId:string;digest:string},expiresAt:number,approvalAvailable:boolean){
    const actions:OwnerAction[]=[{...ref,purpose:'decide',decision:'reject'}];
    if(approvalAvailable)actions.push({...ref,purpose:'decide',decision:'approve'});
    const [reject,approve]=this.#issue(token,actions,expiresAt);
    return {reject,approve:approvalAvailable?approve:undefined};
  }
  // Private in-process lease: no cookie/token is exported to a worker.
  capturePdfLabSession(token:unknown){
    const session=this.#get(token),issuedAt=this.#now();
    if(!session||!Number.isSafeInteger(issuedAt)||issuedAt<0||issuedAt>=session.deadline)throw Error('Owner action unavailable');
    return Object.freeze({deadline:session.deadline,active:()=>{
      const now=this.#now();
      return this.#session===session&&Number.isSafeInteger(now)&&now>=issuedAt&&now<session.deadline;
    }});
  }
  // Offline PDF laboratory only. No browser route or live permission is added.
  issuePdfLabReview(token:unknown,ref:{reviewId:string;commitment:string},expiresAt:number){
    const actions:OwnerAction[]=[{...ref,purpose:'pdf-lab-decide',decision:'reject'},{...ref,purpose:'pdf-lab-decide',decision:'approve'}];
    const [reject,approve]=this.#issue(token,actions,expiresAt);
    return {reject,approve};
  }
  issuePdfPilotReview(token:unknown,ref:{reviewId:string;commitment:string},expiresAt:number){
    const actions:OwnerAction[]=[{...ref,purpose:'pdf-pilot-decide',decision:'reject'},{...ref,purpose:'pdf-pilot-decide',decision:'approve'}];
    const [reject,approve]=this.#issue(token,actions,expiresAt);
    return {reject,approve};
  }
  issuePdfStorageReview(token:unknown,ref:{reviewId:string;commitment:string},expiresAt:number){
    const actions:OwnerAction[]=[{...ref,purpose:'pdf-storage-decide',decision:'reject'},{...ref,purpose:'pdf-storage-decide',decision:'approve'}];
    const [reject,approve]=this.#issue(token,actions,expiresAt);
    return {reject,approve};
  }
  issuePdfMailReview(token:unknown,ref:{planId:string;bindingDigest:string},expiresAt:number){
    const actions:OwnerAction[]=[{...ref,purpose:'pdf-mail-decide',decision:'reject'},{...ref,purpose:'pdf-mail-decide',decision:'approve'}];
    const [reject,approve]=this.#issue(token,actions,expiresAt);
    return {reject,approve};
  }
  consume(token:unknown,csrf:unknown,action:OwnerAction):boolean{
    const s=this.#get(token);
    if(!s||!s.challenges||!valid(csrf))return false;
    const c=s.challenges.find(c=>c.deadline>this.#now()&&timingSafeEqual(c.hash,digest(csrf)));
    if(!c)return false;
    let binding:string;
    try{binding=canonical(action);}catch{return false;}
    if(c.binding!==binding)return false;
    // Consuming either decision invalidates both tokens from the same page.
    delete s.challenges;
    return true;
  }
  logout(token:unknown,csrf:unknown):boolean{
    if(!this.consume(token,csrf,{purpose:'logout'}))return false;
    this.#session=undefined;return true;
  }
}

// Browser adapter must validate these exact values, reject duplicate headers,
// and never trust X-Forwarded-Host/Origin. No bearer-based alternative.
// A deployment selects exactly one origin. Keep the legacy default for
// historical installations and fail closed on unreviewed host values.
export function configuredOwnerOrigin(value:unknown):string{
  if(value===undefined||value==='https://mail-mcp.kairoseth.com')return 'https://mail-mcp.kairoseth.com';
  if(value==='https://mail-private.kairoseth.com')return value;
  throw Error('Unsupported owner origin');
}
export const OWNER_ORIGIN=configuredOwnerOrigin(process.env.MAIL_OWNER_ORIGIN);
export function ownerPostAllowed(origin:unknown,contentType:unknown):boolean{
  return origin===OWNER_ORIGIN&&contentType==='application/x-www-form-urlencoded';
}
export const OWNER_COOKIE='__Host-mail-owner';
export function ownerCookie(token:string):string{
  return OWNER_COOKIE+'='+hex.parse(token)+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600';
}
export function clearOwnerCookie():string{
  return OWNER_COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
}
export function readOwnerCookie(raw:unknown):string|undefined{
  if(typeof raw!=='string'||raw.length>4096)return undefined;
  const matches=raw.split(';').map(v=>v.trim()).filter(v=>v.startsWith(OWNER_COOKIE+'='));
  if(matches.length!==1)return undefined;
  const token=matches[0].slice(OWNER_COOKIE.length+1);
  return valid(token)?token:undefined;
}
