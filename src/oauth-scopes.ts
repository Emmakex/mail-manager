// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Deliberate opt-in: no permission expansion from an existing read-only token.
export const READ_SCOPE='mail:read';
export const PREPARE_SCOPE='mail:prepare';
export function mailScopes(value:unknown,allowPrepare=false):{canPrepare:boolean}|null{
  if(value===READ_SCOPE)return {canPrepare:false};
  if(allowPrepare&&(value===READ_SCOPE+' '+PREPARE_SCOPE||value===PREPARE_SCOPE+' '+READ_SCOPE))return {canPrepare:true};
  return null;
}
export function supportedMailScopes(allowPrepare=false){return allowPrepare?[READ_SCOPE,PREPARE_SCOPE]:[READ_SCOPE];}
