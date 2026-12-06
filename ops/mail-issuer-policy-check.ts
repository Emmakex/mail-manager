// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// CI-only real issuer introspection and SDK status check. No credential output.
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createResourcePolicy } from '../src/oauth-resource.ts';
import { createIntrospector } from '../src/oauth-introspection.ts';
import { makeStatusLab } from '../src/oauth-status-lab.ts';

function requireCheck(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
async function verify(){
  requireCheck(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted','CI only');
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of process.stdin){const b=Buffer.from(chunk);size+=b.length;requireCheck(size<=65536,'fixture too large');chunks.push(b);}
  const cfg=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    policy:Parameters<typeof createResourcePolicy>[0];introspection:Parameters<typeof createIntrospector>[0];token:string};
  requireCheck(cfg.introspection.endpoint==='https://localhost:18445/realms/mail-manager/protocol/openid-connect/token/introspect','unexpected endpoint');
  const inspect=createIntrospector(cfg.introspection);
  const c=await inspect(cfg.token) as Record<string,unknown>;
  console.log('Introspection checks:',JSON.stringify({
    active:c.active===true,issuer:c.iss===cfg.policy.issuer,subject:c.sub===cfg.policy.subject,
    clientId:c.client_id===cfg.policy.clientId,exactAudience:c.aud===cfg.policy.resource||
      (Array.isArray(c.aud)&&c.aud.length===1&&c.aud[0]===cfg.policy.resource),
    expiry:typeof c.exp==='number',exactScope:c.scope==='mail:read'
  }));
  const policy=createResourcePolicy(cfg.policy,inspect);
  const header='Bearer '+cfg.token;
  requireCheck((await policy.authorize(header)).ok,'real claims failed strict policy');
  requireCheck(!(await createResourcePolicy({...cfg.policy,subject:'unmapped-fixture'},inspect).authorize(header)).ok,'wrong subject accepted');
  requireCheck(!(await createResourcePolicy({...cfg.policy,clientId:'other-fixture'},inspect).authorize(header)).ok,'wrong client accepted');
  const server=makeStatusLab(policy).listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
    const url=base+'/mcp/mail-manager';
    const headers={authorization:header,'content-type':'application/json',accept:'application/json, text/event-stream'};
    const rpc=(method:string,params:unknown={},id=1)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params}),signal:AbortSignal.timeout(10000)});
    requireCheck((await fetch(url)).status===401,'anonymous call accepted');
    const init=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'issuer-fixture',version:'1'}});
    requireCheck(init.status===200,'initialize failed');await init.text();
    const listed=await rpc('tools/list',{},2);const list=await listed.text();
    requireCheck(listed.status===200&&list.includes('mail_get_status')&&!/mail_send_approved|mail_prepare_draft|mail_list_messages/.test(list),'unexpected tool list');
    const status=await rpc('tools/call',{name:'mail_get_status',arguments:{}},3);
    requireCheck(status.status===200&&(await status.text()).includes('connection-check'),'status tool failed');
    const denied=await rpc('tools/call',{name:'mail_send_approved',arguments:{}},4);
    requireCheck(/error|isError/i.test(await denied.text()),'send tool not blocked');
    console.log('PASS: real token authenticates status only; anonymous and SMTP denied');
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
try{await verify();}catch(e){const allowed=e instanceof Error?e.message:'';const safe=['CI only','fixture too large','unexpected endpoint','real claims failed strict policy','wrong subject accepted','wrong client accepted','anonymous call accepted','initialize failed','unexpected tool list','status tool failed','send tool not blocked','Token introspection unavailable'];console.error('MAIL_POLICY_CHECK_FAILED:',safe.includes(allowed)?allowed:'unexpected error');process.exitCode=1;}
