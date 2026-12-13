// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Exact route and form policy for the status-only gateway.
import {checkAuthorizationEntry} from './oauth-authorization-entry.ts';
import {mailScopes,supportedMailScopes} from './oauth-scopes.ts';
const realm='/realms/mail-manager';
const oidc=realm+'/protocol/openid-connect/';
export const paths={mcp:'/mcp/mail-manager',metadata:'/.well-known/oauth-protected-resource/mcp/mail-manager',
  asMetadata:'/.well-known/oauth-authorization-server/realms/mail-manager',
  discovery:realm+'/.well-known/openid-configuration',auth:oidc+'auth',token:oidc+'token',
  revoke:oidc+'revoke',introspection:oidc+'token/introspect',login:realm+'/login-actions/authenticate',certs:oidc+'certs'} as const;
export type GatewayConfig=Readonly<{origin:string;resource:string;issuer:string;clientId:string;callback:string;allowPrepare?:boolean}>;
export function gatewayConfig(origin:string,callback:string,allowPrepare=false):GatewayConfig{
  const u=new URL(origin);
  if(u.protocol!=='https:'||u.origin!==origin||u.port||!/^https:\/\/[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(origin)||
    !/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,256}$/.test(callback))throw Error('Invalid gateway configuration');
  return Object.freeze({origin,resource:origin+paths.mcp,issuer:origin+realm,clientId:'mail-manager-chatgpt',callback,allowPrepare});
}
export function authorizationMetadata(c:GatewayConfig){
  return {issuer:c.issuer,authorization_endpoint:c.origin+paths.auth,token_endpoint:c.origin+paths.token,
    revocation_endpoint:c.origin+paths.revoke,scopes_supported:supportedMailScopes(c.allowPrepare===true),response_types_supported:['code'],
    grant_types_supported:['authorization_code','refresh_token'],token_endpoint_auth_methods_supported:['client_secret_basic'],
    revocation_endpoint_auth_methods_supported:['client_secret_basic'],code_challenge_methods_supported:['S256']};
}
type Route={target:'mcp'|'resource-metadata'|'as-metadata'|'issuer';path:string;kind?:'token'|'revoke'|'login'|'asset'|'auth'};
export function selectGatewayRoute(method:string,raw:string,c:GatewayConfig):Route|null{
  if(raw.length>8192||!raw.startsWith('/')||raw.startsWith('//')||/[\x00-\x20\\#]/.test(raw))return null;
  let u:URL;try{u=new URL(raw,c.origin);}catch{return null;}
  if(u.origin!==c.origin||u.pathname!==raw.split('?')[0])return null;
  const p=u.pathname,clean=!raw.includes('?');
  if(p===paths.mcp&&clean&&['POST','GET','DELETE'].includes(method))return {target:'mcp',path:p};
  if(method==='GET'&&clean&&p===paths.metadata)return {target:'resource-metadata',path:p};
  if(method==='GET'&&clean&&p===paths.asMetadata)return {target:'as-metadata',path:p};
  if(method==='GET'&&p===paths.auth&&checkAuthorizationEntry(u.searchParams,c)===null)return {target:'issuer',path:p+u.search,kind:'auth'};
  if(method==='GET'&&clean&&(p===paths.discovery||p===paths.certs))return {target:'issuer',path:p};
  if(method==='GET'&&/^\/resources\/[A-Za-z0-9_-]+\/(?:login|common)\/[A-Za-z0-9_.\/-]+$/.test(p)){
    // Leading slash creates one empty segment; all remaining segments must be nonempty and canonical.
    if(p.slice(1).split('/').every(s=>s&&s!=='.'&&s!=='..'))return {target:'issuer',path:p+u.search,kind:'asset'};
  }
  if(method==='POST'&&p===paths.login)return {target:'issuer',path:p+u.search,kind:'login'};
  if(method==='POST'&&clean&&p===paths.token)return {target:'issuer',path:p,kind:'token'};
  if(method==='POST'&&clean&&p===paths.revoke)return {target:'issuer',path:p,kind:'revoke'};
  return null;
}
export function validGatewayForm(kind:'token'|'revoke',body:string,authorization:string|undefined,c:GatewayConfig){
  if(!authorization||authorization.length>8192||!/^Basic [A-Za-z0-9+/]+={0,2}$/i.test(authorization))return false;
  try{
    const raw=Buffer.from(authorization.slice(6),'base64').toString('utf8'),i=raw.indexOf(':');
    if(i<1||decodeURIComponent(raw.slice(0,i).replace(/\+/g,' '))!==c.clientId||!raw.slice(i+1))return false;
  }catch{return false;}
  if(/%(?![0-9a-f]{2})/i.test(body))return false;
  const p=new URLSearchParams(body),grant=p.get('grant_type');
  const keys=kind==='revoke'?['token','token_type_hint','client_id']:
    grant==='authorization_code'?['grant_type','code','code_verifier','redirect_uri','resource','client_id']:
    grant==='refresh_token'?['grant_type','refresh_token','resource','client_id','scope']:[];
  if(!keys.length||[...p.keys()].some(k=>!keys.includes(k)||p.getAll(k).length!==1))return false;
  if(p.has('client_id')&&p.get('client_id')!==c.clientId)return false;
  if(kind==='revoke')return !!p.get('token')&&(!p.has('token_type_hint')||['access_token','refresh_token'].includes(p.get('token_type_hint')!));
  if(grant==='authorization_code')return p.get('resource')===c.resource&&!!p.get('code')&&p.get('redirect_uri')===c.callback&&/^[A-Za-z0-9._~-]{43,128}$/.test(p.get('code_verifier')??'');
  return !!p.get('refresh_token')&&(!p.has('resource')||p.get('resource')===c.resource)&&(!p.has('scope')||mailScopes(p.get('scope'),c.allowPrepare===true)!==null);
}
export function allowedIssuerRedirect(value:string,c:GatewayConfig){
  try{const u=new URL(value,c.origin),cb=new URL(c.callback);return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&
    ((u.origin===cb.origin&&u.pathname===cb.pathname)||(u.origin===c.origin&&u.pathname.startsWith(realm+'/')));}
  catch{return false;}
}
