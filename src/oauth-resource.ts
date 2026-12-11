// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Resource policy. No SMTP, approval or token issuing.
import {mailScopes,supportedMailScopes} from './oauth-scopes.ts';
type Config=Readonly<{resource:string;issuer:string;subject:string;clientId:string}>;
type Introspect=(token:string)=>Promise<unknown>;
type Denied={ok:false;status:401|403;challenge:string};
const scope='mail:read';
function canonical(s:string){
  const u=new URL(s);
  if(u.protocol!=='https:'||u.href!==s||u.username||u.password||u.search||u.hash||/["\\\x00-\x20]/.test(s))throw Error('Invalid canonical HTTPS URL');
  return u;
}
function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
export function createResourcePolicy(config:Config,introspect:Introspect,now=Date.now,allowPrepare=false){
  const cfg=Object.freeze({...config});
  const resource=canonical(cfg.resource);
  canonical(cfg.issuer);
  if(resource.pathname!=='/mcp/mail-manager' || !cfg.subject.trim()||cfg.subject.length>256||!cfg.clientId.trim()||cfg.clientId.length>256)throw Error('Invalid mail resource configuration');
  const metadataUrl=resource.origin+'/.well-known/oauth-protected-resource'+resource.pathname;
  const metadata=()=>({resource:cfg.resource,authorization_servers:[cfg.issuer],scopes_supported:supportedMailScopes(allowPrepare),bearer_methods_supported:['header']});
  const deny=(status:401|403,missing=false):Denied=>({ok:false,status,challenge:'Bearer resource_metadata="'+metadataUrl+'"'+(missing?'':status===401?', error="invalid_token"':', error="insufficient_scope", scope="'+scope+'"')});
  async function authorize(header:string|undefined):Promise<{ok:true;canPrepare:boolean}|Denied>{
    if(header===undefined)return deny(401,true);
    if(header.length>8192||!/^Bearer [A-Za-z0-9._~+\/-]+=*$/i.test(header))return deny(401);
    let claims:unknown;
    try{claims=await introspect(header.slice(7));}catch{return deny(401);}
    const seconds=Math.floor(now()/1000);
    if(!record(claims)||claims.active!==true||claims.iss!==cfg.issuer||claims.sub!==cfg.subject||
      claims.client_id!==cfg.clientId||typeof claims.exp!=='number'||!Number.isSafeInteger(claims.exp)||claims.exp<=seconds||
      (claims.nbf!==undefined&&(typeof claims.nbf!=='number'||!Number.isSafeInteger(claims.nbf)||claims.nbf>seconds)))return deny(401);
    const audience=typeof claims.aud==='string'?[claims.aud]:claims.aud;
    if(!Array.isArray(audience)||audience.length!==1||audience[0]!==cfg.resource)return deny(401);
    const permission=mailScopes(claims.scope,allowPrepare);
    if(!permission)return deny(403);
    return {ok:true,...permission};
  }
  return {metadataUrl,metadata,authorize};
}
export type ResourcePolicy=ReturnType<typeof createResourcePolicy>;
