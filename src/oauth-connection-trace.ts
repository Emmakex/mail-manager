// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Opt-in bounded diagnostics or persistent, rate-limited lifecycle audit. Never logs paths, URLs, query strings, values,
// authorization headers, cookies, client identifiers, IPs, tokens or credential material.
import type {IncomingMessage,ServerResponse} from 'node:http';
import {paths,type GatewayConfig} from './oauth-gateway-routing.ts';
const rpcNames=new Set(['initialize','notifications/initialized','server/discover','ping','tools/list','tools/call','resources/list','resources/templates/list','prompts/list','subscriptions/listen']);
const methodNames=new Set(['GET','POST','DELETE','HEAD','OPTIONS']);
const routeNames=Object.entries(paths).map(([label,path])=>[path,label] as const);
export function classifyRequest(method:string,url:string,authorization:string|undefined,origin:string|undefined){
  const path=url.split('?')[0];
  const route=routeNames.find(([p])=>p===path)?.[1]??(path.startsWith('/resources/')?'asset':'other');
  return {method:methodNames.has(method)?method:'other',route,auth:authorization===undefined?'absent':/^Basic /i.test(authorization)?'basic':/^Bearer /i.test(authorization)?'bearer':'other',origin:origin===undefined?'absent':origin==='null'?'opaque':'present'};
}
function scopeShape(p:URLSearchParams){
  const values=p.getAll('scope'),scope=values[0];
  return {scope:values.length===0?'absent':values.length!==1?'duplicate':scope==='mail:read'?'read':
    scope==='mail:read mail:prepare'||scope==='mail:prepare mail:read'?'read-prepare':'other',
    offlineRequested:values.some(v=>v.split(' ').includes('offline_access'))};
}
type AuditDetail=Partial<{rpc:string;grant:string;resource:string;callback:string;verifier:string;extraFields:boolean;duplicateFields:boolean;scope:string;offlineRequested:boolean}>;
export function classifyBody(route:string,data:Buffer,c:GatewayConfig):AuditDetail{
  if(route==='mcp'){
    try{const msg=JSON.parse(data.toString('utf8'));const name=msg?.method;return {rpc:typeof name==='string'&&rpcNames.has(name)?name:'other'};}catch{return {rpc:'invalid-json'};}
  }
  if(route==='token'||route==='revoke'){
    const p=new URLSearchParams(data.toString('utf8'));
    const grant=p.get('grant_type');
    return {...scopeShape(p),grant:grant==='authorization_code'?'code':grant==='refresh_token'?'refresh':'other',
      resource:!p.has('resource')?'absent':p.getAll('resource').length===1&&p.get('resource')===c.resource?'match':'mismatch',
      callback:!p.has('redirect_uri')?'absent':p.getAll('redirect_uri').length===1&&p.get('redirect_uri')===c.callback?'match':'mismatch',
      verifier:!p.has('code_verifier')?'absent':/^[A-Za-z0-9._~-]{43,128}$/.test(p.get('code_verifier')??'')?'shape-ok':'invalid',
      extraFields:[...p.keys()].some(k=>!['grant_type','code','code_verifier','redirect_uri','resource','client_id','refresh_token','scope','token','token_type_hint'].includes(k)),
      duplicateFields:[...p.keys()].some(k=>p.getAll(k).length!==1)};
  }
  return {};
}
export function makeConnectionTrace(enabled:boolean,now=Date.now,emit=(line:string)=>console.info(line)){
  const expires=now()+600000;
  let remaining=120;
  return (req:IncomingMessage,res:ServerResponse)=>{
    const observation={stage:'boundary',upstream:0,inspect:(_data:Buffer,_c:GatewayConfig)=>{}};
    if(!enabled||remaining<=0||now()>=expires)return observation;
    remaining--;
    const request=classifyRequest(req.method??'',req.url??'',req.headers.authorization,req.headers.origin);
    let detail:ReturnType<typeof classifyBody>={};
    observation.inspect=(data,c)=>{detail=classifyBody(request.route,data,c);};
    let logged=false;
    const finish=(complete:boolean)=>{if(logged)return;logged=true;
      emit('MAIL_OAUTH_TRACE '+JSON.stringify({...request,...detail,stage:observation.stage,status:complete?res.statusCode:0,upstream:observation.upstream}));
    };
    res.once('finish',()=>finish(true));res.once('close',()=>finish(res.writableFinished));
    return observation;
  };
}

/** Persistent opt-in audit; only lifecycle outcomes, never raw request/response data.
 * Independent hourly budgets protect refresh visibility from noisy MCP calls.
 * Journald retention is an operator policy, not controlled by this function.
 */
export function makeOAuthLifecycleAudit(enabled:boolean,now=Date.now,emit=(line:string)=>console.info(line)){
  const budgets=new Map<string,{start:number;count:number;reported:boolean}>();
  return (req:IncomingMessage,res:ServerResponse)=>{
    const observation={stage:'boundary',upstream:0,inspect:(_data:Buffer,_c:GatewayConfig)=>{}};
    if(!enabled)return observation;
    const request=classifyRequest(req.method??'',req.url??'',req.headers.authorization,req.headers.origin);
    const group=request.route==='token'||request.route==='revoke'?'token':request.route==='auth'||request.route==='login'?'browser':request.route==='mcp'?'mcp':null;
    if(!group)return observation;
    let detail:ReturnType<typeof classifyBody>={};
    if(request.route==='auth'&&(req.url?.length??0)<=8192){
      detail=scopeShape(new URLSearchParams(req.url?.split('?').slice(1).join('?')??''));
    }
    if(group==='token')observation.inspect=(data,c)=>{detail=classifyBody(request.route,data,c);};
    let logged=false;
    const finish=(complete:boolean)=>{
      if(logged)return;logged=true;
      const status=complete?res.statusCode:0;
      if(group==='mcp'&&complete&&status<400)return;
      const t=now();
      let budget=budgets.get(group);
      if(!budget||t>=budget.start+3600000){budget={start:t,count:0,reported:false};budgets.set(group,budget);}
      if(budget.count>=60){
        if(!budget.reported){budget.reported=true;emit('MAIL_OAUTH_AUDIT '+JSON.stringify({group,event:'rate-limited'}));}
        return;
      }
      budget.count++;
      emit('MAIL_OAUTH_AUDIT '+JSON.stringify({...request,...detail,stage:observation.stage,status,upstream:observation.upstream}));
    };
    res.once('finish',()=>finish(true));res.once('close',()=>finish(res.writableFinished));
    return observation;
  };
}
