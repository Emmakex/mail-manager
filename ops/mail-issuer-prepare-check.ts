// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Real issuer tokens, synthetic CRM backend. CI only.
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {createIntrospector} from '../src/oauth-introspection.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import type {CrmPrepareInput} from '../src/crm-prepare-tool.ts';
function requireCheck(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
async function verify(){
  requireCheck(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted','CI only');
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of process.stdin){const b=Buffer.from(chunk);size+=b.length;requireCheck(size<=65536,'fixture limit');chunks.push(b);}
  const cfg=JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    policy:Parameters<typeof createResourcePolicy>[0];introspection:Parameters<typeof createIntrospector>[0];readToken:string;prepareToken:string};
  requireCheck(cfg.introspection.endpoint==='https://localhost:18445/realms/mail-manager/protocol/openid-connect/token/introspect','unexpected endpoint');
  const inspect=createIntrospector(cfg.introspection);
  const policy=createResourcePolicy(cfg.policy,inspect,Date.now,true);
  const read=await policy.authorize('Bearer '+cfg.readToken),write=await policy.authorize('Bearer '+cfg.prepareToken);
  requireCheck(read.ok&&!read.canPrepare&&write.ok&&write.canPrepare,'real scope mismatch');
  requireCheck(!(await createResourcePolicy(cfg.policy,inspect).authorize('Bearer '+cfg.prepareToken)).ok,'disabled scope accepted');
  let calls=0;
  const input={brand:'kairoseth' as const,outreach:'OUT-0099',snapshot:'a'.repeat(64)};
  const prepare=async(v:CrmPrepareInput)=>{calls++;return {outreach:v.outreach,snapshot:v.snapshot,leadId:'LEAD-0099',marca:v.brand,draft_id:'12345678-1234-4234-8234-123456789abc',digest:'b'.repeat(64),estado:'prepared',envio_autorizado:false};};
  const server=makeStatusLab(policy,undefined,undefined,prepare).listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const rpc=async(token:string,method:string,params:Record<string,unknown>={})=>{
    const v='2026-07-28';
    const headers:Record<string,string>={authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream','MCP-Protocol-Version':v,'Mcp-Method':method};
    if(method==='tools/call')headers['Mcp-Name']=String(params.name);
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':v,'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'prepare-fixture',version:'1'}}}}),signal:AbortSignal.timeout(10000)});
    requireCheck(response.status===200,'MCP rejected');return await response.text();
  };
  try{
    requireCheck(!(await rpc(cfg.readToken,'tools/list')).includes('mail_prepare_draft'),'read token exposed prepare');
    const list=await rpc(cfg.prepareToken,'tools/list');
    requireCheck(list.includes('mail_prepare_draft')&&!list.includes('mail_send_approved'),'write tool list mismatch');
    requireCheck(/error|isError/i.test(await rpc(cfg.readToken,'tools/call',{name:'mail_prepare_draft',arguments:input}))&&calls===0,'read token invoked prepare');
    const result=await rpc(cfg.prepareToken,'tools/call',{name:'mail_prepare_draft',arguments:input});
    requireCheck(result.includes('draft_id')&&result.includes('envio_autorizado')&&Number(calls)===1,'prepare fixture failed');
    requireCheck(/error|isError/i.test(await rpc(cfg.prepareToken,'tools/call',{name:'mail_send_approved',arguments:{}})),'send exposed');
    console.log('PASS: real issuer tokens enforce distinct modern MCP read and prepare handlers; SMTP denied');
  }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
}
try{await verify();}catch{console.error('MAIL_ISSUER_PREPARE_CHECK_FAILED');process.exitCode=1;}
