// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {request} from 'node:http';
import type {Server} from 'node:http';
import {Outbox} from '../src/outbox.ts';
import {OwnerBrowserLogin} from '../src/owner-review-login.ts';
import {OwnerReviewController} from '../src/owner-review-controller.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {OwnerCatalog} from '../src/owner-review-catalog.ts';
import {OwnerReviewAdapter} from '../src/owner-review-adapter.ts';
import {ownerPortal} from '../src/owner-review-http.ts';
import {sha256} from '../src/reviewed-send.ts';
import {MANIFEST_TTL_MS} from '../src/owner-review-grant.ts';

const origin='https://owner.example.invalid',host='owner.example.invalid';
async function call(server:Server,path:string,opts:{cookie?:string;body?:string;origin?:string;host?:string}={}){
 const address=server.address();if(!address||typeof address==='string')throw Error('Missing test listener');
 return new Promise<{status:number;headers:Record<string,string|string[]|undefined>;body:Buffer}>((resolve,reject)=>{
  const headers:Record<string,string>={Host:opts.host??host,'X-Forwarded-Proto':'https'};
  if(opts.cookie)headers.Cookie=opts.cookie;
  if(opts.body!==undefined){headers.Origin=opts.origin??origin;headers['Content-Type']='application/x-www-form-urlencoded';headers['Content-Length']=String(Buffer.byteLength(opts.body));}
  const req=request({hostname:'127.0.0.1',port:address.port,path,method:opts.body===undefined?'GET':'POST',headers,agent:false},res=>{
   const chunks:Buffer[]=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode??0,headers:res.headers,body:Buffer.concat(chunks)}));
  });req.on('error',reject);req.end(opts.body);
 });
}
function fixture(stale=false,peer?:string){
 const box=new Outbox(':memory:'),now=1700000000000,keys=generateKeyPairSync('ed25519');
 const d=box.draft(box.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Synthetic review',
  body:'Synthetic body <script>',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
 let exchanges=0,stages=0,fetches=0,challenge='';
 const login=new OwnerBrowserLogin({origin,clientId:'test.apps.googleusercontent.com',clock:()=>now,exchange:async q=>{
  exchanges++;assert.equal(createHash('sha256').update(q.verifier).digest('base64url'),challenge);
  return {subject:'owner-test',authenticatedAt:now-(stale?600000:0),expiresAt:now+900000};}});
 const controller=new OwnerReviewController({origin,expectedOwner:'owner-test',signingKey:keys.privateKey,outbox:box.db,clock:()=>now});
 const sessions=new OwnerSessions('owner-test',id=>controller.revoke(id),()=>now);
 const pdf=Buffer.from('%PDF-1.4\nsynthetic test\n%%EOF');
 const catalog=new OwnerCatalog(box.db,[{key:'cv',label:'Perfil',file_id:'fixture-file-123',filename:'cv.pdf',sha256:sha256(pdf),size:pdf.length}],async ref=>{fetches++;assert.equal(ref.file_id,'fixture-file-123');return pdf;});
 const adapter=new OwnerReviewAdapter(controller,sessions,async(g,_,bytes)=>{
  stages++;assert.equal(g.draftId,d.id);assert.equal(g.draftDigest,d.digest);
  assert.deepEqual(bytes,g.attachment?pdf:Buffer.alloc(0));
  return {state:'staged',draftId:g.draftId,draftDigest:g.draftDigest,expiresAt:g.reviewedAt+MANIFEST_TTL_MS};});
 const server=ownerPortal({origin,login,sessions,catalog,adapter,clock:()=>now,peer});
 async function signIn(){
  const start=await call(server,'/auth/google/start');assert.equal(start.status,303);
  const u=new URL(String(start.headers.location));challenge=u.searchParams.get('code_challenge')??'';
  assert.equal(u.searchParams.get('code_challenge_method'),'S256');
  const c=(start.headers['set-cookie'] as string[])[0].split(';')[0];
  const q=new URLSearchParams({state:u.searchParams.get('state')??'',code:'synthetic-code',iss:'https://accounts.google.com'});
  const callback='/auth/google/callback?'+q;
  const fail=await call(server,callback+'&state=duplicate',{cookie:c});assert.equal(fail.status,400);
  assert.equal(exchanges,0);
  const done=await call(server,callback,{cookie:c});assert.equal(done.status,303);
  const cookies=done.headers['set-cookie'] as string[];assert.equal(cookies.length,2);
  assert.match(cookies[1],/Secure; HttpOnly; SameSite=Strict/);
  const replay=await call(server,callback,{cookie:c});assert.equal(replay.status,400);assert.equal(exchanges,1);
  return cookies[1].split(';')[0];
 }
 return {box,d,server,pdf,signIn,counts:()=>({exchanges,stages,fetches})};
}
async function run(stale:boolean,fn:(f:ReturnType<typeof fixture>)=>Promise<void>){
 const f=fixture(stale);
 await new Promise<void>(resolve=>f.server.listen(0,'127.0.0.1',resolve));
 try{await fn(f);}finally{f.server.closeAllConnections();await new Promise<void>(resolve=>f.server.close(()=>resolve()));f.box.close();}
}
const csrf=(html:string)=>{const s=html.match(/name="csrf" value="([^"]+)"/)?.[1];assert.ok(s);return s;};
for(const withPdf of [false,true])test('real HTTP login and review route, PDF='+withPdf,async()=>run(false,async f=>{
 const guest=await call(f.server,'/');assert.equal(guest.status,200);assert.doesNotMatch(guest.body.toString(),/recipient@example.invalid/);
 const cookie=await f.signIn();
 const home=await call(f.server,'/',{cookie});assert.match(home.body.toString(),/recipient@example.invalid/);
 const open='csrf='+csrf(home.body.toString())+'&draft='+f.d.id+'&document='+ (withPdf?'cv':'none');
 assert.equal((await call(f.server,'/review/open',{cookie,body:open+'&csrf=duplicate'})).status,400);
 assert.equal((await call(f.server,'/review/open',{cookie,body:open,origin:'https://other.invalid'})).status,400);
 const review=await call(f.server,'/review/open',{cookie,body:open});
 assert.equal(review.status,200);assert.match(review.body.toString(),/Synthetic body &lt;script&gt;/);
 const html=review.body.toString(),url=html.match(/action="(\/review\/[^"]+\/approve)"/)?.[1];assert.ok(url);
 const approve='csrf='+csrf(html)+'&confirm=yes';
 if(withPdf){
  assert.equal((await call(f.server,url,{cookie,body:approve})).status,400);
  const doc=await call(f.server,url.replace('/approve','/document'),{cookie});assert.equal(doc.status,200);assert.deepEqual(doc.body,f.pdf);
  assert.match(String(doc.headers['content-disposition']),/cv.pdf/);
 }
 const done=await call(f.server,url,{cookie,body:approve});assert.equal(done.status,200);assert.match(done.body.toString(),/El envío aún no está confirmado/);
 assert.equal(f.counts().stages,1);assert.equal(f.counts().fetches,withPdf?1:0);
 assert.equal((await call(f.server,url,{cookie,body:approve})).status,400);
 assert.equal(f.box.receipt(f.d.id).status,'prepared');
 const out=await call(f.server,'/logout',{cookie,body:'csrf='+csrf(home.body.toString())});assert.equal(out.status,303);
 const after=await call(f.server,'/',{cookie});assert.doesNotMatch(after.body.toString(),/recipient@example.invalid/);
}));
test('stale provider authentication is not replaced by token issue time',async()=>run(true,async f=>{
 const cookie=await f.signIn();const home=await call(f.server,'/',{cookie});assert.match(home.body.toString(),/no es suficientemente reciente/);
 const review=await call(f.server,'/review/open',{cookie,body:'csrf='+csrf(home.body.toString())+'&draft='+f.d.id+'&document=none'});
 const html=review.body.toString(),url=html.match(/action="(\/review\/[^"]+\/approve)"/)?.[1];assert.ok(url);
 assert.equal((await call(f.server,url,{cookie,body:'csrf='+csrf(html)+'&confirm=yes'})).status,400);
 assert.equal(f.counts().stages,0);
}));
test('host, arbitrary document selectors and unauthorized review are denied',async()=>run(false,async f=>{
 assert.equal((await call(f.server,'/',{host:'other.invalid'})).status,400);
 assert.equal((await call(f.server,'/review/open',{body:'csrf=abc&draft='+f.d.id+'&document=none'})).status,400);
 const cookie=await f.signIn(),home=await call(f.server,'/',{cookie});
 const base='csrf='+csrf(home.body.toString())+'&draft='+f.d.id+'&document=';
 assert.equal((await call(f.server,'/review/open',{cookie,body:base+'..%2Fetc%2Fpasswd'})).status,400);
 assert.equal((await call(f.server,'/review/open',{cookie,body:base+'unknown'})).status,400);
 assert.equal(f.counts().fetches,0);
}));

test('private proxy peer is checked from TCP socket, not forwarded headers',async()=>{
 const f=fixture(false,'172.20.0.3');
 await new Promise<void>(resolve=>f.server.listen(0,'127.0.0.1',resolve));
 try{await assert.rejects(call(f.server,'/'));assert.equal(f.counts().exchanges,0);}
 finally{f.server.closeAllConnections();await new Promise<void>(resolve=>f.server.close(()=>resolve()));f.box.close();}
});
