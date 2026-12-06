// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRequest,classifyBody,makeConnectionTrace} from '../src/oauth-connection-trace.ts';
import {gatewayConfig} from '../src/oauth-gateway-routing.ts';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
const c=gatewayConfig('https://mail.example.invalid','https://chatgpt.com/connector/oauth/synthetic');
test('trace redacts all untrusted strings and OAuth values',()=>{
  const secret='SENSITIVE_FIXTURE';
  const req=classifyRequest('POST','/realms/mail-manager/protocol/openid-connect/token?code='+secret,'Basic '+secret,secret);
  assert.deepEqual(req,{method:'POST',route:'token',auth:'basic',origin:'present'});
  const data=Buffer.from(new URLSearchParams({grant_type:'authorization_code',code:secret,resource:c.resource,redirect_uri:c.callback,code_verifier:'a'.repeat(43),[secret]:secret}).toString());
  const detail=classifyBody('token',data,c);
  assert.equal(detail.extraFields,true);assert.equal(detail.resource,'match');
  assert.doesNotMatch(JSON.stringify({req,detail}),/SENSITIVE_FIXTURE|synthetic|mail.example.invalid/);
  assert.deepEqual(classifyBody('mcp',Buffer.from(JSON.stringify({method:secret,params:{secret}})),c),{rpc:'other'});
  assert.deepEqual(classifyRequest(secret,'/'+secret,secret,secret),{method:'other',route:'other',auth:'other',origin:'present'});
});
test('trace is disabled by default, bounded and expires',()=>{
  const lines:string[]=[];let now=0;
  const invoke=(trace:ReturnType<typeof makeConnectionTrace>)=>{
    const req={method:'POST',url:'/mcp/mail-manager',headers:{authorization:'Bearer secret'}} as IncomingMessage;
    const res=Object.assign(new EventEmitter(),{statusCode:200,writableFinished:true}) as unknown as ServerResponse;
    const o=trace(req,res);o.inspect(Buffer.from('{"method":"tools/list"}'),c);
    res.emit('finish');res.emit('close');
  };
  invoke(makeConnectionTrace(false,()=>now,l=>lines.push(l)));assert.equal(lines.length,0);
  const trace=makeConnectionTrace(true,()=>now,l=>lines.push(l));
  for(let i=0;i<122;i++)invoke(trace);
  assert.equal(lines.length,120);assert.ok(lines.every(l=>l.includes('"rpc":"tools/list"')&&!l.includes('secret')));
  const next=makeConnectionTrace(true,()=>now,l=>lines.push(l));now=600001;invoke(next);assert.equal(lines.length,120);
});
