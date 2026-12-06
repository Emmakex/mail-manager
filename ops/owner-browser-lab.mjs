// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Hosted CI only. Local HTTPS, synthetic data, no production requests.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash,X509Certificate} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpsServer} from 'node:https';
import {request} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {OwnerSessions,OWNER_ORIGIN,makeOwnerVerifier,verifyOwnerPassword} from '../src/owner-review-session.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';
import {readPublicationCandidate,writeExclusiveTextManifest} from '../src/owner-approval-publisher.ts';
const chromePath=process.env.MAIL_CI_CHROME;
if(process.env.GITHUB_ACTIONS!=='true'||!chromePath||process.getuid?.()===0)throw Error('Hosted nonroot CI browser only');
const host=new URL(OWNER_ORIGIN).host,secret='a'.repeat(64);
const dir=mkdtempSync(join(tmpdir(),'mail-owner-browser-'));
const ledger=new Outbox(':memory:'),store=new DatabaseSync(':memory:');
let backend,edge,chrome,ws;
const pending=new Map();
let nextId=0;
function cdp(method,params={},sessionId){
  const id=++nextId;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},6000);
    pending.set(id,{resolve,reject,timer});
    ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
}
async function listening(server){
  server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;
}
async function close(server){
  if(!server)return;
  server.closeAllConnections?.();
  await new Promise(resolve=>server.close(resolve));
}
try{
  const plans=new OwnerReviewPlans(store,ledger.db),verifier=await makeOwnerVerifier(secret);
  const sessions=new OwnerSessions(p=>verifyOwnerPassword(verifier,p));
  const draft=ledger.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'fixture@example.invalid',subject:'Browser synthetic review',body:'Exact synthetic text, no delivery.',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  let published=0;
  backend=makeOwnerReviewHttp(sessions,plans,Date.now,async req=>{
    published++;
    const manifest=readPublicationCandidate(store,ledger.db,req);
    return writeExclusiveTextManifest(dir,process.getuid(),process.getgid(),manifest);
  });
  const port=await listening(backend);
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-keyout',key,'-out',cert],{stdio:'ignore'});
  const pem=readFileSync(cert);
  const pin=createHash('sha256').update(new X509Certificate(pem).publicKey.export({format:'der',type:'spki'})).digest('base64');
  const posts=[];
  // Exact host and routes only; all upstream requests go to local loopback.
  // Never log headers, form bodies, cookie values or browser data.
  edge=httpsServer({key:readFileSync(key),cert:pem},(req,res)=>{
    if(req.headers.host!==host||!req.url?.startsWith('/owner/')){
      res.writeHead(404);res.end();return;
    }
    if(req.method==='POST')posts.push({path:req.url,origin:req.headers.origin});
    const upstream=request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},reply=>{
      res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
    });
    upstream.on('error',()=>{res.writeHead(502);res.end();});
    req.pipe(upstream);
  });
  const tlsPort=await listening(edge);
  chrome=spawn(chromePath,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check','--no-proxy-server','--disable-quic','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+join(dir,'profile'),'--host-resolver-rules=MAP '+host+':443 127.0.0.1:'+tlsPort+', MAP * ~NOTFOUND','--ignore-certificate-errors-spki-list='+pin,'about:blank'],{stdio:['ignore','ignore','ignore']});
  chrome.once('exit',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Browser exited'));}pending.clear();});
  // Chromium chooses an ephemeral loopback port. The private profile's
  // DevToolsActivePort file binds the WebSocket to this browser instance.
  // This avoids relying on descriptor inheritance through Chrome wrappers.
  let endpoint;
  for(let i=0;i<150;i++){
    if(chrome.exitCode!==null||chrome.signalCode!==null)throw Error('Browser exited before readiness');
    try{
      const lines=readFileSync(join(dir,'profile','DevToolsActivePort'),'utf8').trim().split('\n');
      if(lines.length===2&&/^\d{1,5}$/.test(lines[0])&&Number(lines[0])>0&&Number(lines[0])<=65535&&/^\/devtools\/browser\/[a-f0-9-]{36}$/.test(lines[1])){
        endpoint='ws://127.0.0.1:'+lines[0]+lines[1];break;
      }
    }catch(e){if(e.code!=='ENOENT')throw e;}
    await delay(100);
  }
  if(!endpoint)throw Error('Browser readiness timeout');
  ws=new WebSocket(endpoint);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Browser WebSocket readiness timeout')),6000);
    ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    ws.addEventListener('error',()=>{clearTimeout(timer);reject(Error('Browser WebSocket failed'));},{once:true});
  });
  ws.addEventListener('message',event=>{
    const msg=JSON.parse(event.data),p=pending.get(msg.id);
    if(!p)return;
    clearTimeout(p.timer);pending.delete(msg.id);
    if(msg.error)p.reject(Error('Browser command failed'));else p.resolve(msg.result);
  });
  ws.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Browser WebSocket closed'));}pending.clear();});
  console.log('REAL_CHROMIUM_LOOPBACK_CDP_READY');
  const {targetId}=await cdp('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});
  await cdp('Page.enable',{},sessionId);
  await cdp('Network.enable',{},sessionId);
  async function evaluate(expression){
    const value=await cdp('Runtime.evaluate',{expression,returnByValue:true},sessionId);
    if(value.exceptionDetails)throw Error('Browser evaluation failed');
    return value.result.value;
  }
  async function waitFor(expression,label){
    for(let i=0;i<80;i++){
      try{if(await evaluate(expression))return;}catch{}
      await delay(100);
    }
    throw Error('Browser did not reach '+label);
  }
  const url=OWNER_ORIGIN+'/owner/review?draftId='+draft.id;
  const nav=await cdp('Page.navigate',{url},sessionId);
  assert.equal(nav.errorText,undefined);
  await waitFor('location.href==='+JSON.stringify(url)+' && !!document.querySelector("form[action=\\\"/owner/login\\\"]")','login form');
  assert.equal(await evaluate('window.isSecureContext'),true);
  assert.equal(await evaluate('document.cookie.includes("__Host-mail-prelogin")'),false);
  const pre=await cdp('Network.getCookies',{urls:[url]},sessionId);
  assert.ok(pre.cookies.some(c=>c.name==='__Host-mail-prelogin'&&c.secure&&c.httpOnly&&c.sameSite==='Strict'));
  await evaluate('document.querySelector("#password").value='+JSON.stringify(secret)+';document.querySelector("form").requestSubmit();true');
  await waitFor('!!document.querySelector("form[action=\\\"/owner/begin\\\"]")','authenticated begin form');
  const session=await cdp('Network.getCookies',{urls:[url]},sessionId);
  assert.ok(session.cookies.some(c=>c.name==='__Host-mail-owner'&&c.secure&&c.httpOnly&&c.sameSite==='Strict'));
  assert.equal(await evaluate('document.cookie.includes("__Host-mail-owner")'),false);
  await evaluate('document.querySelector("form").requestSubmit();true');
  await waitFor('!!document.querySelector("form[action=\\\"/owner/approve\\\"]")','exact review');
  assert.equal(await evaluate('document.body.innerText.includes("fixture@example.invalid")'),true);
  assert.equal(await evaluate('document.body.innerText.includes("Exact synthetic text, no delivery.")'),true);
  assert.equal(await evaluate('document.querySelector("form[action=\\\"/owner/approve\\\"] input[name=csrf]").value!==document.querySelector("form[action=\\\"/owner/reject\\\"] input[name=csrf]").value'),true);
  await evaluate('document.querySelector("form[action=\\\"/owner/approve\\\"]").requestSubmit();true');
  await waitFor('document.querySelector("h1")?.textContent==="Correo aprobado"','synthetic approval');
  assert.equal(published,1);
  assert.equal(ledger.receipt(draft.id).status,'prepared');
  assert.equal(JSON.parse(readFileSync(join(dir,draft.id+'.json'),'utf8')).digest,draft.digest);
  await evaluate('document.querySelector("a[href=\\\"/owner/logout\\\"]").click();true');
  await waitFor('!!document.querySelector("form[action=\\\"/owner/logout\\\"]")','logout form');
  await evaluate('document.querySelector("form").requestSubmit();true');
  await waitFor('document.querySelector("h1")?.textContent==="Sesión cerrada"','logout result');
  const after=await cdp('Network.getCookies',{urls:[url]},sessionId);
  assert.ok(!after.cookies.some(c=>c.name==='__Host-mail-owner'));
  assert.deepEqual(posts.map(p=>p.path),['/owner/login','/owner/begin','/owner/approve','/owner/logout']);
  assert.ok(posts.every(p=>p.origin===OWNER_ORIGIN));
  console.log('REAL_HTTPS_BROWSER_ORIGIN_COOKIES_APPROVAL_LOGOUT_OK');
  console.log('SYNTHETIC_MANIFEST_ONLY_NO_EMAIL_SENT');
}finally{
  ws?.close();
  if(chrome&&chrome.exitCode===null&&chrome.signalCode===null){const done=once(chrome,'exit');chrome.kill('SIGKILL');await done;}
  await close(edge);await close(backend);
  store.close();ledger.close();rmSync(dir,{recursive:true,force:true});
}
