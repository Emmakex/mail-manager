// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private owner portal HTTP handler, behind a dedicated HTTPS reverse proxy.
// No SMTP, arbitrary files, forwarded identity, or public MCP tool.
import {createServer} from 'node:http';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {OwnerBrowserLogin} from './owner-review-login.ts';
import {clearLoginCookie} from './owner-review-login.ts';
import type {OwnerSessions} from './owner-review-session.ts';
import type {OwnerCatalog} from './owner-review-catalog.ts';
import type {OwnerReviewAdapter} from './owner-review-adapter.ts';

const HEADERS={'Cache-Control':'no-store, private','Pragma':'no-cache','Referrer-Policy':'no-referrer',
 'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
 'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
 'Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
const UUID='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const esc=(x:string)=>x.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
function page(title:string,body:string){
 return '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+esc(title)+'</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:48rem;margin:auto;padding:1.5rem;color:#172538}section{border:1px solid #aeb8c4;border-radius:.7rem;padding:1rem;margin:1rem 0}label{display:block;font-weight:600}select,button{font:inherit;min-height:44px;max-width:100%;margin:.5rem 0}button{padding:.5rem 1rem;background:#20599a;color:white;border:1px solid #20599a;border-radius:.4rem}a:focus-visible,button:focus-visible,select:focus-visible{outline:3px solid #b66b00;outline-offset:3px}p,option{overflow-wrap:anywhere}</style><main><h1>'+esc(title)+'</h1>'+body+'</main></html>';
}
function send(res:ServerResponse,status:number,body:string|Buffer,extra:Record<string,string|string[]>={}){
 const b=Buffer.isBuffer(body)?body:Buffer.from(body);
 res.writeHead(status,{...HEADERS,'Content-Type':'text/html; charset=utf-8','Content-Length':String(b.length),...extra});res.end(b);
}
function header(req:IncomingMessage,name:string):string|undefined{
 const found:string[]=[];
 for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()===name)found.push(req.rawHeaders[i+1]);
 if(found.length>1)throw Error('Duplicate header');
 return found[0];
}
function fields(raw:string,allowed:string[],required=allowed){
 if(!/^[\x20-\x7e]*$/.test(raw)||/%(?![0-9A-Fa-f]{2})/.test(raw))throw Error('Invalid encoding');
 const out:Record<string,string>=Object.create(null);
 for(const [k,v] of new URLSearchParams(raw)){
  if(!allowed.includes(k)||Object.hasOwn(out,k))throw Error('Unexpected field');
  out[k]=v;
 }
 if(required.some(k=>!Object.hasOwn(out,k)))throw Error('Missing field');
 return out;
}
async function form(req:IncomingMessage){
 const ct=header(req,'content-type');
 if(!ct||!/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(ct))throw Error('Invalid form');
 const n=header(req,'content-length');
 if(!n||!/^\d{1,4}$/.test(n)||Number(n)<1||Number(n)>1024||header(req,'transfer-encoding'))throw Error('Invalid length');
 const chunks:Buffer[]=[];let total=0;
 for await(const b of req){const bytes=Buffer.isBuffer(b)?b:Buffer.from(b);total+=bytes.length;if(total>1024||total>Number(n)){req.destroy();throw Error('Body too large');}chunks.push(bytes);}
 if(total!==Number(n))throw Error('Incomplete form');
 return Buffer.concat(chunks);
}
export function ownerPortal(config:{
 origin:string;login:OwnerBrowserLogin;sessions:OwnerSessions;catalog:OwnerCatalog;adapter:OwnerReviewAdapter;
 clock?:()=>number;peer?:string;
}){
 const u=new URL(config.origin);
 if(u.protocol!=='https:'||u.origin!==config.origin)throw Error('Invalid portal origin');
 const csrfKey=randomBytes(32);
 const csrf=(sessionId:string)=>createHmac('sha256',csrfKey).update(sessionId).digest('base64url');
 const checkCsrf=(sessionId:string,value:string)=>{
  const a=Buffer.from(csrf(sessionId)),b=Buffer.from(value);
  if(a.length!==b.length||!timingSafeEqual(a,b))throw Error('Invalid challenge');
 };
 const now=config.clock??Date.now;
 let inflight=0;
 const server=createServer({maxHeaderSize:16384,requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
  if(config.peer!==undefined&&req.socket.remoteAddress!==config.peer){req.socket.destroy();return;}
  if(inflight>=4){send(res,503,page('Servicio ocupado','<p>Vuelve al panel más tarde.</p>'));return;}
  inflight++;
  try{
   const host=header(req,'host'),cookie=header(req,'cookie'),origin=header(req,'origin');
   // Proxy must overwrite this header and forward the dedicated canonical Host.
   if(host!==u.host||header(req,'x-forwarded-proto')!=='https')throw Error('Invalid origin');
   const raw=req.url??'';
   if(!raw.startsWith('/')||raw.startsWith('//')||raw.length>8192||raw.includes('#'))throw Error('Invalid target');
   const url=new URL(raw,config.origin);
   if(url.origin!==config.origin)throw Error('Invalid target');
   const path=url.pathname;
   if(path!=='/auth/google/callback'&&url.search)throw Error('Unexpected query');
   if(req.method!=='GET'&&req.method!=='POST')throw Error('Invalid method');
   if(req.method==='POST'&&origin!==config.origin)throw Error('Cross-origin request');
   if(req.method==='GET'&&(header(req,'transfer-encoding')||(header(req,'content-length')??'0')!=='0'))throw Error('Unexpected body');
   if(req.method==='GET'&&path==='/auth/google/start'){
    const a=config.login.start();
    send(res,303,'',{Location:a.location,'Set-Cookie':a.cookie});return;
   }
   if(req.method==='GET'&&path==='/auth/google/callback'){
    const q=fields(url.search.slice(1),['state','code','iss','scope','authuser','prompt'],['state','code','iss']);
    const identity=await config.login.finish(cookie,{state:q.state,code:q.code,iss:q.iss});
    const s=config.sessions.issue(identity);
    send(res,303,'',{Location:'/','Set-Cookie':[clearLoginCookie,s.cookie]});return;
   }
   if(req.method==='GET'&&path==='/'){
    let session;
    try{session=config.sessions.resolve(cookie);}catch{
     send(res,200,page('Mail Manager · Acceso privado','<p>Acceso exclusivo del propietario.</p><p><a href="/auth/google/start">Identificarse con Google</a></p>'));return;
    }
    const items=config.catalog.list();
    const options=items.drafts.map(d=>'<option value="'+esc(d.id)+'">'+esc(d.brand+' · '+d.leadId+' · '+d.to+' · '+d.subject)+'</option>').join('');
    const docs=items.documents.map(d=>'<option value="'+esc(d.key)+'">'+esc(d.label+' · '+d.filename)+'</option>').join('');
    const token=esc(csrf(session.sessionId));
    const stale=now()-session.authenticatedAt>300000;
    const message=stale?'<p role="status">La identificación no es suficientemente reciente para aprobar. Vuelve a identificarte; si Google no confirma una autenticación reciente, la aprobación seguirá bloqueada.</p><p><a href="/auth/google/start">Volver a identificarme</a></p>':'<p>Selecciona un borrador real y revisa el mensaje completo antes de aprobar.</p>';
    send(res,200,page('Centro privado de aprobaciones',message+
     (options?'<form action="/review/open" method="post"><input type="hidden" name="csrf" value="'+token+'"><label for="draft">Borrador</label><select name="draft" id="draft" required>'+options+'</select><label for="document">Documento</label><select id="document" name="document" required><option value="" selected disabled>Seleccionar explícitamente</option><option value="none">Sin adjuntos</option>'+docs+'</select><p><button>Revisar correo</button></p></form>':'<p>No hay borradores disponibles.</p>')+
     '<form method="post" action="/logout"><input type="hidden" name="csrf" value="'+token+'"><button>Cerrar sesión</button></form>'));return;
   }
   const session=config.sessions.resolve(cookie);
   if(req.method==='POST'&&path==='/logout'){
    const q=fields((await form(req)).toString('utf8'),['csrf']);checkCsrf(session.sessionId,q.csrf);
    const clear=config.sessions.revoke(cookie);send(res,303,'',{Location:'/','Set-Cookie':clear});return;
   }
   if(req.method==='POST'&&path==='/review/open'){
    const q=fields((await form(req)).toString('utf8'),['csrf','draft','document']);checkCsrf(session.sessionId,q.csrf);
    const d=await config.catalog.resolve(q.draft,q.document);
    const review=config.adapter.open(cookie,q.draft,d.attachment,d.pdf);
    send(res,200,review.html,{...review.headers});return;
   }
   const m=path.match(new RegExp('^/review/('+UUID+')/(document|approve|reject)$'));
   if(m&&req.method==='GET'&&m[2]==='document'){
    const d=config.adapter.document(cookie,m[1]);send(res,200,d.bytes,{...d.headers});return;
   }
   if(m&&req.method==='POST'&&(m[2]==='approve'||m[2]==='reject')){
    const result=await config.adapter.decide(cookie,m[1],{method:'POST',origin:origin??'',action:m[2],contentType:header(req,'content-type'),body:await form(req)});
    send(res,200,page(result.state==='rejected'?'Autorización rechazada':'Autorización registrada',result.state==='rejected'?'<p>No se ha autorizado ni enviado el mensaje.</p><a href="/">Volver</a>':'<p>Autorización protegida preparada. El envío aún no está confirmado. Referencia: '+esc(result.draftId)+'; caduca: '+esc(new Date(result.expiresAt).toISOString())+'.</p><a href="/">Volver</a>'));return;
   }
   send(res,404,page('Ruta no disponible','<a href="/">Volver</a>'));
  }catch{
   // No personal content, callback query, secrets or internal exceptions in logs.
   if(!res.headersSent&&!res.destroyed)send(res,400,page('Operación no confirmada','<p>No repitas una aprobación incierta. Comprueba el estado antes de continuar.</p><a href="/">Volver al panel</a>'));
  }finally{inflight--;}
 });
 server.maxConnections=16;server.keepAliveTimeout=2000;
 return server;
}
