// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Browser-bound OAuth challenge; the token exchange/identity verification is
// supplied by a trusted server-only adapter, never by HTTP request claims.
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';
const AUTH='https://accounts.google.com/o/oauth2/v2/auth';
export const LOGIN_COOKIE='__Host-mm-login';
const TTL=300000;
const opaque=()=>randomBytes(32).toString('base64url');
const token=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const input=z.strictObject({state:token,code:z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/),iss:z.literal('https://accounts.google.com')});
type Exchange=(request:{code:string;verifier:string;nonce:string})=>Promise<unknown>;
function equal(a:string,b:string){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
export function readLoginCookie(header:unknown){
 if(typeof header!=='string'||header.length>4096)throw Error('Missing login context');
 const items=header.split(';').map(x=>x.trim()).filter(x=>x.startsWith(LOGIN_COOKIE+'='));
 if(items.length!==1)throw Error('Missing login context');
 return token.parse(items[0].slice(LOGIN_COOKIE.length+1));
}
export const clearLoginCookie=LOGIN_COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
export class OwnerBrowserLogin{
 private readonly pending=new Map<string,{state:string;nonce:string;verifier:string;expires:number}>();
 private readonly clientId:string;
 private readonly callback:string;
 private readonly exchange:Exchange;
 private readonly clock:()=>number;
 private active=0;
 private starts:number[]=[];
 constructor(config:{origin:string;clientId:string;exchange:Exchange;clock?:()=>number}){
  const u=new URL(config.origin);
  if(u.protocol!=='https:'||u.origin!==config.origin)throw Error('Invalid origin');
  this.clientId=z.string().regex(/^[A-Za-z0-9_-]{1,200}\.apps\.googleusercontent\.com$/).parse(config.clientId);
  this.callback=u.origin+'/auth/google/callback';this.exchange=config.exchange;this.clock=config.clock??Date.now;
 }
 private now(){const n=this.clock();if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid clock');return n;}
 start(){
  const now=this.now();
  this.starts=this.starts.filter(t=>now-t<60000);
  for(const [id,p] of this.pending)if(p.expires<=now)this.pending.delete(id);
  if(this.pending.size>=8||this.starts.length>=10)throw Error('Login temporarily unavailable');
  this.starts.push(now);
  const browser=opaque(),state=opaque(),nonce=opaque(),verifier=opaque();
  this.pending.set(browser,{state,nonce,verifier,expires:now+TTL});
  const q=new URLSearchParams({client_id:this.clientId,redirect_uri:this.callback,response_type:'code',
   scope:'openid email',access_type:'online',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
   code_challenge_method:'S256',prompt:'select_account',claims:JSON.stringify({id_token:{auth_time:{essential:true}}})});
  return {location:AUTH+'?'+q,cookie:LOGIN_COOKIE+'='+browser+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300'};
 }
 async finish(cookie:unknown,raw:unknown){
  const browser=readLoginCookie(cookie),i=input.parse(raw),p=this.pending.get(browser),now=this.now();
  if(!p||p.expires<=now||!equal(i.state,p.state)||this.active>=2)throw Error('Login challenge invalid');
  // Consume before any network exchange, including failure.
  this.pending.delete(browser);this.active++;
  try{
   const identity=await this.exchange({code:i.code,verifier:p.verifier,nonce:p.nonce});
   if(this.now()>=p.expires)throw Error('Login expired');
   return identity;
  }finally{this.active--;}
 }
}
