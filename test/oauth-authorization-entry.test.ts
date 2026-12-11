// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkAuthorizationEntry} from '../src/oauth-authorization-entry.ts';
const config={resource:'https://mail.example.invalid/mcp/mail-manager',clientId:'mail-manager-chatgpt',callback:'https://chatgpt.com/connector/oauth/mail-ci-fixture'};
const request=()=>new URLSearchParams({resource:config.resource,client_id:config.clientId,redirect_uri:config.callback,scope:'mail:read',state:'fixture-state',response_type:'code',code_challenge:'a'.repeat(43),code_challenge_method:'S256',response_mode:'query'});
test('permits exact authorization request and bounded ui_locales',()=>{
  const p=request();assert.equal(checkAuthorizationEntry(p,config),null);
  p.set('ui_locales','es-ES en');assert.equal(checkAuthorizationEntry(p,config),null);
  p.append('ui_locales','en');assert.equal(checkAuthorizationEntry(p,config),'invalid_request');
});
test('rejects unknown, duplicate or missing resource before forwarding',()=>{
  const p=request();p.set('resource','https://social.example.invalid/mcp');assert.equal(checkAuthorizationEntry(p,config),'invalid_target');
  p.set('resource',config.resource);p.append('resource',config.resource);assert.equal(checkAuthorizationEntry(p,config),'invalid_target');
  p.delete('resource');assert.equal(checkAuthorizationEntry(p,config),'invalid_target');
});
test('rejects cross-product scope, alternate callback, weak PKCE, indirection and malformed locales',()=>{
  for(const [k,v] of [['scope','social:read'],['scope','mail:read mail:send'],['client_id','smm-chatgpt'],['redirect_uri',config.callback+'/'],['code_challenge_method','plain'],['code_challenge','short'],['request_uri','https://other.invalid/request'],['response_mode','fragment'],['ui_locales','es_ES'],['state','']]){
    const p=request();p.set(k,v);assert.equal(checkAuthorizationEntry(p,config),'invalid_request',k);
  }
});
