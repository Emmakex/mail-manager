// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { discoveryUrls, inspectPublicMcp } from '../ops/check-public-mcp.ts';

const endpoint='https://mail.example.invalid/mcp/mail-manager';
const urls=discoveryUrls(endpoint);
const fixture=({legacy=false,wrongResource=false,redirect=false}={}) => (async (input,init)=>{
  assert.equal(init?.redirect,'manual');
  assert.equal(new Headers(init?.headers).has('authorization'),false);
  if(String(input)===endpoint) {
    assert.equal(init?.method,'POST');
    assert.equal(JSON.parse(String(init?.body)).method,'initialize');
    return new Response(null,{status:401,headers:{'www-authenticate':legacy?'Bearer':'Bearer resource_metadata="'+urls.pathMetadata+'"'}});
  }
  assert.equal(init?.method,'GET');
  if(String(input)===urls.pathMetadata&&!legacy) {
    if(redirect)return new Response(null,{status:302,headers:{location:'https://elsewhere.example.invalid/'}});
    return Response.json({resource:wrongResource?'https://other.example.invalid/mcp':endpoint,authorization_servers:['https://issuer.example.invalid/realm/mail']});
  }
  return new Response(null,{status:404});
}) satisfies typeof fetch;

test('legacy bearer and missing discovery reproduce the historic integration gap',async()=>{
  const result=await inspectPublicMcp(endpoint,fixture({legacy:true}));
  assert.equal(result.challenge.status,401);
  assert.equal(result.pathMetadata.status,404);
  assert.equal(result.oauthDiscoveryReady,false);
  assert.equal(result.sendingTested,false);
});
test('recognizes exact advertised metadata; does not claim authenticated MCP readiness',async()=>{
  const result=await inspectPublicMcp(endpoint,fixture());
  assert.equal(result.oauthDiscoveryReady,true);
  assert.equal(result.authenticatedMcpTested,false);
});
test('rejects mismatched resources, redirects and unsafe endpoint forms',async()=>{
  for(const options of [{wrongResource:true},{redirect:true}])
    assert.equal((await inspectPublicMcp(endpoint,fixture(options))).oauthDiscoveryReady,false);
  for(const invalid of ['http://example.invalid/mcp','https://user:pass@example.invalid/mcp','https://example.invalid/mcp?token=bad'])
    assert.throws(()=>discoveryUrls(invalid));
});
