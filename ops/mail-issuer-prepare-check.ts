// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Real issuer tokens, synthetic CRM backend. CI only.
import {once} from 'node:events';
import {startMailGateway} from '../src/oauth-gateway.ts';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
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
    policy:Parameters<typeof createResourcePolicy>[0];introspection:Parameters<typeof createIntrospector>[0];readToken:string;prepareToken:string;readRefresh:string;prepareRefresh:string;clientId:string;clientSecret:string;fixtureDir:string;caPath:string};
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
    const readDiscovery=await rpc(cfg.readToken,'tools/list');
    requireCheck(readDiscovery.includes('mail_prepare_draft')&&!readDiscovery.includes('mail_send_approved'),'read discovery mismatch');
    const list=await rpc(cfg.prepareToken,'tools/list');
    requireCheck(list.includes('mail_prepare_draft')&&!list.includes('mail_send_approved'),'write tool list mismatch');
    const deniedRead=await rpc(cfg.readToken,'tools/call',{name:'mail_prepare_draft',arguments:input});
    requireCheck(deniedRead.includes('mcp/www_authenticate')&&deniedRead.includes('insufficient_scope')&&deniedRead.includes('mail:read mail:prepare')&&calls===0,'read token challenge failed');
    const result=await rpc(cfg.prepareToken,'tools/call',{name:'mail_prepare_draft',arguments:input});
    requireCheck(result.includes('draft_id')&&result.includes('envio_autorizado')&&Number(calls)===1,'prepare fixture failed');
    requireCheck(/error|isError/i.test(await rpc(cfg.prepareToken,'tools/call',{name:'mail_send_approved',arguments:{}})),'send exposed');
    console.log('PASS: real issuer tokens enforce distinct modern MCP read and prepare handlers; SMTP denied');
  }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
  await verifyGateway(cfg);
}
async function verifyGateway(cfg:{readToken:string;prepareToken:string;readRefresh:string;prepareRefresh:string;clientId:string;clientSecret:string;fixtureDir:string;caPath:string}){
  const dir=await mkdtemp(join(tmpdir(),'crm-gateway-'));
  const child=spawn('python3',['-B','test/crm-prepare-fixture.py',dir,'gateway'],{stdio:['ignore','pipe','pipe']});
  const done=new Promise<number|null>((ok,fail)=>{child.once('error',fail);child.once('exit',ok);});
  const lines=createInterface({input:child.stdout});
  const first=new Promise<string>((ok,fail)=>{lines.once('line',ok);child.once('exit',()=>fail(Error('fixture exited before readiness')));});
  child.stderr.resume();
  const original=process.env.MAIL_OAUTH_PREPARE;
  let app:Awaited<ReturnType<typeof startMailGateway>>|undefined;
  const call=(port:number,path:string,token?:string,method?:string,params:Record<string,unknown>={})=>new Promise<{status:number;body:string}>((ok,fail)=>{
    const v='2026-07-28';
    const headers:Record<string,string>={host:'mail.example.invalid',accept:'application/json, text/event-stream'};
    if(token)headers.authorization='Bearer '+token;
    let data:Buffer|undefined;
    if(method){
      data=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':v,'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'prepare-gateway-fixture',version:'1'}}}}));
      Object.assign(headers,{'content-type':'application/json','content-length':String(data.length),'MCP-Protocol-Version':v,'Mcp-Method':method});
      if(method==='tools/call')headers['Mcp-Name']=String(params.name);
    }
    const req=request({hostname:'127.0.0.1',port,path,method:method?'POST':'GET',headers,signal:AbortSignal.timeout(10000)},res=>{
      const parts:Buffer[]=[];let size=0;
      res.on('data',p=>{size+=p.length;if(size>262144)res.destroy(Error('response limit'));else parts.push(p);});
      res.on('error',fail);res.on('aborted',()=>fail(Error('response aborted')));
      res.on('end',()=>ok({status:res.statusCode??0,body:Buffer.concat(parts).toString('utf8')}));
    });req.on('error',fail);req.end(data);
  });
  const path='/mcp/mail-manager',metadata='/.well-known/oauth-protected-resource'+path;
  requireCheck(cfg.clientId==='mail-manager-chatgpt'&&/^[a-f0-9]{64}$/.test(cfg.clientSecret),'invalid synthetic client');
  const refresh=(port:number,token:string,scope:string)=>new Promise<{status:number;body:string}>((ok,fail)=>{
    const data=Buffer.from(new URLSearchParams({grant_type:'refresh_token',client_id:cfg.clientId,refresh_token:token,resource:'https://mail.example.invalid'+path,scope}).toString());
    const req=request({hostname:'127.0.0.1',port,path:'/realms/mail-manager/protocol/openid-connect/token',method:'POST',
      headers:{host:'mail.example.invalid',authorization:'Basic '+Buffer.from(cfg.clientId+':'+cfg.clientSecret).toString('base64'),'content-type':'application/x-www-form-urlencoded','content-length':String(data.length)},
      signal:AbortSignal.timeout(15000)},res=>{
      const parts:Buffer[]=[];let size=0;
      res.on('data',p=>{size+=p.length;if(size>262144)res.destroy(Error('response limit'));else parts.push(p);});
      res.on('error',fail);res.on('aborted',()=>fail(Error('response aborted')));
      res.on('end',()=>ok({status:res.statusCode??0,body:Buffer.concat(parts).toString('utf8')}));
    });req.on('error',fail);req.end(data);
  });
  try{
    const {snapshot}=JSON.parse(await first);
    const input={brand:'kairoseth',outreach:'OUT-0099',snapshot};
    delete process.env.MAIL_OAUTH_PREPARE;
    app=await startMailGateway(cfg.fixtureDir,cfg.caPath,0,join(dir,'absent'));
    const off=await call(app.port,metadata);
    requireCheck(off.status===200&&JSON.stringify(JSON.parse(off.body).scopes_supported)==='["mail:read"]','default metadata changed');
    requireCheck((await call(app.port,path,cfg.prepareToken,'tools/list')).status===403,'default accepted write token');
    requireCheck((await refresh(app.port,cfg.prepareRefresh,'mail:read mail:prepare')).status===400,'disabled prepare refresh accepted');
    await app.close();app=undefined;
    process.env.MAIL_OAUTH_PREPARE='1';
    let failed=false;try{const unexpected=await startMailGateway(cfg.fixtureDir,cfg.caPath,0,join(dir,'absent'));await unexpected.close();}catch{failed=true;}
    requireCheck(failed,'missing socket accepted');
    app=await startMailGateway(cfg.fixtureDir,cfg.caPath,0,join(dir,'socket'));
    const on=await call(app.port,metadata);
    requireCheck(on.status===200&&JSON.stringify(JSON.parse(on.body).scopes_supported)==='["mail:read","mail:prepare"]','enabled metadata mismatch');
    const rpc=async(token:string,method:string,params:Record<string,unknown>={})=>{
      const r=await call(app!.port,path,token,method,params);requireCheck(r.status===200,'gateway MCP rejected');return JSON.parse(r.body);
    };
    requireCheck((await refresh(app.port,cfg.prepareRefresh,'mail:read mail:prepare mail:send')).status===400,'send refresh scope accepted');
    const renewed=await refresh(app.port,cfg.prepareRefresh,'mail:read mail:prepare');
    requireCheck(renewed.status===200,'explicit combined refresh failed');
    const next=JSON.parse(renewed.body);
    requireCheck(typeof next.access_token==='string'&&typeof next.refresh_token==='string'&&next.scope.split(' ').sort().join(' ')==='mail:prepare mail:read','refreshed grant mismatch');
    const readAttempt=await refresh(app.port,cfg.readRefresh,'mail:read mail:prepare');
    let readToken=cfg.readToken;
    if(readAttempt.status===200){
      const readGrant=JSON.parse(readAttempt.body);
      requireCheck(typeof readGrant.access_token==='string'&&readGrant.scope==='mail:read','issuer expanded read-only refresh grant');
      readToken=readGrant.access_token;
    }else requireCheck(readAttempt.status===400&&['invalid_scope','invalid_grant'].includes(JSON.parse(readAttempt.body).error),'unexpected read scope response');
    console.log('PASS: real gateway combined refresh; disabled mode and original read grant cannot elevate; send denied');
    const readList=await rpc(readToken,'tools/list');
    requireCheck(JSON.stringify(readList).includes('mail_prepare_draft')&&!JSON.stringify(readList).includes('mail_send_approved'),'gateway read discovery mismatch');
    const writeList=await rpc(next.access_token,'tools/list');
    requireCheck(JSON.stringify(writeList).includes('mail_prepare_draft')&&!JSON.stringify(writeList).includes('mail_send_approved'),'gateway write list mismatch');
    const denied=await rpc(readToken,'tools/call',{name:'mail_prepare_draft',arguments:input});
    requireCheck(denied.result?.isError===true&&denied.result?._meta?.['mcp/www_authenticate']?.length===1&&denied.result._meta['mcp/www_authenticate'][0].includes('insufficient_scope')&&denied.result._meta['mcp/www_authenticate'][0].includes('mail:read mail:prepare'),'gateway read challenge missing');
    const bad=await rpc(next.access_token,'tools/call',{name:'mail_prepare_draft',arguments:{...input,body:'unsafe'}});
    requireCheck(/error|isError/i.test(JSON.stringify(bad)),'raw input accepted');
    const callPrepare=async()=>{
      const msg=await rpc(next.access_token,'tools/call',{name:'mail_prepare_draft',arguments:input});
      requireCheck(msg.result&&!msg.result.isError,'private preparation failed');
      return JSON.parse(msg.result.content[0].text);
    };
    const prepared=await callPrepare();
    requireCheck(prepared.estado==='prepared'&&prepared.envio_autorizado===false&&prepared.snapshot===snapshot,'prepared fixture mismatch');
    requireCheck(JSON.stringify(await callPrepare())===JSON.stringify(prepared),'duplicate reservation readback mismatch');
    requireCheck(await done===0,'synthetic CRM count mismatch');
    console.log('PASS: real gateway, Keycloak token and Python Unix broker; default disabled, exact scope and single synthetic reservation');
  }finally{
    if(app)await app.close();
    if(child.exitCode===null){child.kill();await done.catch(()=>{});}
    if(original===undefined)delete process.env.MAIL_OAUTH_PREPARE;else process.env.MAIL_OAUTH_PREPARE=original;
    await rm(dir,{recursive:true,force:true});
  }
}
try{await verify();}catch{console.error('MAIL_ISSUER_PREPARE_CHECK_FAILED');process.exitCode=1;}
