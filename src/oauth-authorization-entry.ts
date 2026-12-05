// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Pure gate for the narrow authorization proxy. No HTTP forwarding.
import {mailScopes} from './oauth-scopes.ts';
export function checkAuthorizationEntry(params:URLSearchParams,config:Readonly<{resource:string;clientId:string;callback:string;allowPrepare?:boolean}>):'invalid_target'|'invalid_request'|null{
  const resources=params.getAll('resource');
  if(resources.length!==1||resources[0]!==config.resource)return 'invalid_target';
  const allowed=new Set(['client_id','response_type','redirect_uri','scope','state','code_challenge','code_challenge_method','resource','response_mode','ui_locales']);
  const seen=new Set<string>();
  for(const [key,value] of params){
    if(!allowed.has(key)||seen.has(key)||value.length>2048)return 'invalid_request';
    seen.add(key);
  }
  const locales=params.get('ui_locales');
  if(locales!==null&&(locales.length>256||!/^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*(?: [A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)*$/.test(locales)))return 'invalid_request';
  if(params.get('client_id')!==config.clientId||params.get('response_type')!=='code'||
     params.get('redirect_uri')!==config.callback||!mailScopes(params.get('scope'),config.allowPrepare===true)||
     params.get('code_challenge_method')!=='S256'||!/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge')??'')||
     !params.get('state')||(params.has('response_mode')&&params.get('response_mode')!=='query'))return 'invalid_request';
  return null;
}
