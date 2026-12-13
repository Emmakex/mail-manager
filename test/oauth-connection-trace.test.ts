// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRequest,classifyBody,makeConnectionTrace,makeOAuthLifecycleAudit} from '../src/oauth-connection-trace.ts';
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

test('persistent lifecycle audit is opt-in, redacted, rate-limited per group and renews budget',()=>{
  let t=0;const lines:string[]=[];
  const invoke=(audit:ReturnType<typeof makeOAuthLifecycleAudit>,route:string,status:number,body='',stage='form',upstream=0)=>{
    const req={method:'POST',url:route,headers:{authorization:'Basic SENSITIVE_FIXTURE',origin:'https://secret.invalid'}} as IncomingMessage;
    const res=Object.assign(new EventEmitter(),{statusCode:status,writableFinished:true}) as unknown as ServerResponse;
    const o=audit(req,res);o.stage=stage;o.upstream=upstream;o.inspect(Buffer.from(body),c);
    res.emit('finish');res.emit('close');
  };
  const token='/realms/mail-manager/protocol/openid-connect/token';
  const form='grant_type=refresh_token&refresh_token=SENSITIVE_FIXTURE&scope=mail%3Aread+mail%3Aprepare';
  invoke(makeOAuthLifecycleAudit(false,()=>t,l=>lines.push(l)),token,400,form);assert.equal(lines.length,0);
  const audit=makeOAuthLifecycleAudit(true,()=>t,l=>lines.push(l));
  for(let i=0;i<70;i++)invoke(audit,'/mcp/mail-manager',401,'{}');
  assert.equal(lines.length,61);
  invoke(audit,'/mcp/mail-manager',200,'{}');assert.equal(lines.length,61);
  invoke(audit,token,400,form);assert.equal(lines.length,62);
  assert.match(lines.at(-1)!,/"grant":"refresh"/);assert.match(lines.at(-1)!,/"scope":"read-prepare"/);
  assert.match(lines.at(-1)!,/"stage":"form"/);
  for(let i=0;i<70;i++)invoke(audit,token,400,form);
  assert.equal(lines.length,122);
  t=3600001;invoke(audit,token,200,form,'issuer-upstream',200);assert.equal(lines.length,123);
  invoke(audit,'/realms/mail-manager/protocol/openid-connect/auth?scope=mail%3Aread+offline_access&state=SENSITIVE_FIXTURE',404);
  assert.match(lines.at(-1)!,/"offlineRequested":true/);
  assert.ok(lines.every(l=>!l.includes('SENSITIVE_FIXTURE')&&!l.includes('secret.invalid')&&!l.includes('refresh_token')));
});
