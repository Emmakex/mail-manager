// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Loopback-only UI candidate. No public MCP, SMTP or credentials loader.
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import * as z from 'zod/v4';
import {OwnerSessions,OWNER_ORIGIN,ownerPostAllowed,ownerCookie,clearOwnerCookie,readOwnerCookie} from './owner-review-session.ts';
import type {OwnerReviewApi} from './owner-review-plans.ts';
import type {OwnerDispatchPlans} from './owner-dispatch-plans.ts';
import {ownerDispatchReceiptSchema} from './owner-reviewed-dispatch.ts';
import type {OwnerAttachmentApproval} from './owner-attachment-approval.ts';
import type {attachmentApprovalRequest} from './owner-attachment-approval.ts';
import {publicationReceiptSchema,type OwnerApprovalPublisher} from './owner-approval-client.ts';
import type {CommercialPdfStorageFlow} from './commercial-pdf-storage-flow.ts';
import type {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import type {PdfOwnerPilot} from './pdf-owner-pilot.ts';
import type {PdfOwnerReviewLab} from './pdf-owner-review-lab.ts';
import {OwnerIngress,OWNER_CLIENT_HEADER} from './owner-ingress.ts';
import {ownerCsp,loginPage,beginPage,reviewPage,logoutPage,resultPage,reviewRecoveryPage,reviewLocation,pdfLabLocation,pdfLabLoginPage,pdfLabReviewPage,pdfStorageReviewPage,pdfStorageStartPage,pdfStorageLoginPage,pdfDestinationReviewPage,pdfMailReviewPage,pdfStoredMailLink,approvedMailSendLink,ownerDispatchReviewPage} from './owner-review-ui.ts';
const uuid=z.uuid(),hex=z.string().regex(/^[a-f0-9]{64}$/);
// Optional private adapter; production wiring must authenticate the exact
// owner decision, use the protected provisioner and never send a MAC to HTML.
export interface OwnerPdfDestinationApi{
  // null means independently verified readiness for this review, not failure.
  preview(reviewId:string,token:string):Promise<ReturnType<typeof import('./commercial-pdf-owner-destination.ts').previewOwnerPdfDestination>|null>;
  approve(reviewId:string,token:string,csrf:string,address:string):Promise<unknown>;
}
export interface OwnerPdfMailApi{
  plans:Pick<OwnerAttachmentApproval,'begin'|'preview'|'decide'>;
  publish(request:ReturnType<typeof attachmentApprovalRequest.parse>):Promise<unknown>;
}
const destinationReceipt=z.strictObject({reviewId:hex,expiresAt:z.number().int().positive(),
  workerReady:z.literal(true),attachmentStored:z.literal(false),approvalCreated:z.literal(false),sent:z.literal(false)});
const HOST=new URL(OWNER_ORIGIN).host;
const PRELOGIN='__Host-mail-prelogin';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const cookieValue=(raw:string|undefined,name:string)=>{
  if(typeof raw!=='string'||raw.length>4096)return undefined;
  const found=raw.split(';').map(v=>v.trim()).filter(v=>v.startsWith(name+'='));
  if(found.length!==1)return undefined;
  const value=found[0].slice(name.length+1);return hex.safeParse(value).success?value:undefined;
};
const preCookie=(v:string,age:number)=>PRELOGIN+'='+v+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age;
function exact(params:URLSearchParams,keys:string[]){
  if([...params.keys()].length!==keys.length||keys.some(k=>params.getAll(k).length!==1))throw Error('Invalid form');
  return Object.fromEntries(keys.map(k=>[k,params.get(k)!]));
}
async function form(req:IncomingMessage,keys:string[],alternate?:string[]){
  const raw=req.headers['content-length'];
  if(typeof raw!=='string'||!/^\d+$/.test(raw)||Number(raw)>4096||Number(raw)<1)throw Error('Invalid body');
  const chunks:Buffer[]=[];let total=0;
  for await(const chunk of req){const data=Buffer.from(chunk);total+=data.length;if(total>4096)throw Error('Body limit');chunks.push(data);}
  if(total!==Number(raw))throw Error('Incomplete body');
  const params=new URLSearchParams(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  return exact(params,alternate&&params.has('reviewId')?alternate:keys);
}
export function makeOwnerReviewHttp(sessions:OwnerSessions,plans:OwnerReviewApi,now=Date.now,publish?:OwnerApprovalPublisher,requireEdgeSource=false,pdfLab?:Pick<PdfOwnerReviewLab,'review'|'decide'>,pdfPilot?:Pick<PdfOwnerPilot,'review'|'decide'>,pdfStorage?:Pick<CommercialPdfConsent,'review'|'decide'>,pdfFlow?:Pick<CommercialPdfStorageFlow,'previewStart'|'start'|'review'|'decide'|'store'>,pdfDestination?:OwnerPdfDestinationApi,pdfMail?:OwnerPdfMailApi,dispatch?:Pick<OwnerDispatchPlans,'offer'|'preview'|'dispatch'>&Partial<Pick<OwnerDispatchPlans,'recover'>>){
  if(dispatch&&(!publish||!requireEdgeSource))throw Error('Separate owner dispatch mode required');
  if(pdfMail&&(!pdfFlow||!pdfDestination||!requireEdgeSource))throw Error('Separate permanent attachment mode required');
  if(pdfDestination&&!pdfFlow)throw Error('Destination review requires storage flow');
  if(pdfFlow&&(pdfStorage||pdfLab||pdfPilot))throw Error('Separate storage mode required');
  const storage=pdfFlow??pdfStorage;
  if(pdfLab&&pdfPilot)throw Error('Separate PDF modes required');
  const pdf=pdfPilot??pdfLab;
  const ingress=new OwnerIngress();
  const loginChallenges=new Map<string,{target:string;kind:'draft'|'pdf'|'storage';expires:number;source:string}>();
  function loginForm(res:ServerResponse,target:string,source:string,previous?:string,failed=false,kind:'draft'|'pdf'|'storage'='draft'){
    for(const [k,v] of loginChallenges)if(v.expires<=now())loginChallenges.delete(k);
    // Reload replaces the caller's own outstanding challenge. No cross-source eviction.
    if(previous){const old=loginChallenges.get(hash(previous));if(old?.source===source)loginChallenges.delete(hash(previous));}
    if(loginChallenges.size>=64||[...loginChallenges.values()].filter(v=>v.source===source).length>=2){
      res.setHeader('Retry-After','60');
      return html(res,429,resultPage('Acceso temporalmente limitado','Inténtalo más tarde.'));
    }
    const csrf=randomBytes(32).toString('hex');
    loginChallenges.set(hash(csrf),{target,kind,expires:now()+300000,source});
    res.setHeader('Set-Cookie',preCookie(csrf,300));return html(res,failed?401:200,kind==='draft'?loginPage(target,csrf,failed):kind==='storage'?pdfStorageLoginPage(target,csrf,failed):pdfLabLoginPage(target,csrf,failed,!!pdfPilot));
  }
  function html(res:ServerResponse,status:number,body:string){
    res.statusCode=status;res.setHeader('Content-Type','text/html; charset=utf-8');res.end(body);
  }
  function redirect(res:ServerResponse,location:string){res.statusCode=303;res.setHeader('Location',location);res.end();}
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192},(req,res)=>{
    res.setHeader('Cache-Control','no-store, max-age=0');res.setHeader('Pragma','no-cache');
    res.setHeader('Content-Security-Policy',ownerCsp);res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    let stage='ingress',recovery:string|undefined;
    const deny=(status:number)=>{
      // Fixed taxonomy only; never log URL, cookies, identifiers or exception text.
      console.warn('MAIL_OWNER_HTTP_DENIED status='+status+' stage='+stage);
      return html(res,status,reviewRecoveryPage(status,recovery));
    };
    void(async()=>{
      if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==HOST||req.headers.authorization!==undefined||req.headers['transfer-encoding']!==undefined)return deny(403);
      for(const name of ['host','origin','cookie','content-type','content-length','authorization',OWNER_CLIENT_HEADER])if((req.headersDistinct[name]?.length??0)>1)return deny(400);
      if(!req.url||req.url.length>512||!req.url.startsWith('/owner/')||req.url.startsWith('//'))return deny(404);
      const url=new URL(req.url,OWNER_ORIGIN);
      if(url.origin!==OWNER_ORIGIN||url.hash)return deny(404);
      const token=readOwnerCookie(req.headers.cookie);
      // The public bridge must replace this header with the actual socket peer.
      // Local mode deliberately ignores forwarded hints. Neither mode treats IP as authentication.
      const source=ingress.key(requireEdgeSource?req.headers[OWNER_CLIENT_HEADER]:'127.0.0.1');
      if(!source)return deny(403);
      if(requireEdgeSource&&!sessions.authenticated(token)&&!ingress.admit(source,now())){
        res.setHeader('Retry-After','60');return deny(429);
      }
      if(req.method==='GET'){
        stage='get_origin';
        if(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')return deny(400);
        if(req.headers.origin!==undefined&&req.headers.origin!==OWNER_ORIGIN)return deny(403);
        // Storage decisions are a distinct, opt-in mode. A trusted private
        // caller must already have created a review bound to this owner session.
        // Never rebind an old review after login or accept metadata from a URL.
        if(url.pathname==='/owner/pdf-storage-start'){
          if(!pdfFlow)return deny(404);
          const p=url.searchParams,tracked=p.has('utm_source');
          if(tracked){if(p.getAll('utm_source').length!==1||p.get('utm_source')!=='chatgpt.com')return deny(400);p.delete('utm_source');}
          const reviewId=hex.parse(exact(p,['reviewId']).reviewId);
          if(tracked)return redirect(res,'/owner/pdf-storage-start?reviewId='+reviewId);
          if(!token||!sessions.authenticated(token))return loginForm(res,reviewId,source,cookieValue(req.headers.cookie,PRELOGIN),false,'storage');
          if(pdfDestination){
            const destination=await pdfDestination.preview(reviewId,token);
            if(!sessions.authenticated(token))return deny(401);
            if(destination){
              if(destination.plan.binding.reviewId!==reviewId||destination.plan.expiresAt<=now()||
                !destination.plan.addresses.includes(destination.address))return deny(403);
              return html(res,200,pdfDestinationReviewPage(destination));
            }
          }
          return html(res,200,pdfStorageStartPage(pdfFlow.previewStart(reviewId,token)));
        }
        if(url.pathname==='/owner/dispatch-review'){
          if(!dispatch)return deny(404);
          stage='dispatch_review';
          const id=hex.parse(exact(url.searchParams,['planId']).planId);
          if(!token||!sessions.authenticated(token))return deny(401);
          const p=await dispatch.preview(id,token);
          if(p.planId!==id||p.expiresAt<=now()||!sessions.authenticated(token))return deny(403);
          return html(res,200,ownerDispatchReviewPage(p));
        }
        if(url.pathname==='/owner/pdf-mail-review'){
          if(!pdfMail)return deny(404);
          stage='pdf_mail_review';
          const id=hex.parse(exact(url.searchParams,['planId']).planId);
          if(!token||!sessions.authenticated(token))return deny(401);
          const p=await pdfMail.plans.preview(id,token);
          if(p.planId!==id||p.expiresAt<=now()||!sessions.authenticated(token))return deny(403);
          return html(res,200,pdfMailReviewPage(p));
        }
        if(url.pathname==='/owner/pdf-storage-review'){
          if(!storage)return deny(404);
          stage='pdf_storage_review';
          const reviewId=hex.parse(exact(url.searchParams,['reviewId']).reviewId);
          if(!token||!sessions.authenticated(token))return deny(401);
          const p=await storage.review(reviewId,token);
          if(p.binding.reviewId!==reviewId||p.binding.purpose!=='commercial-pdf-storage-v1')return deny(403);
          return html(res,200,pdfStorageReviewPage(p));
        }
        // Keep decision POSTs exact. Only review GETs may normalize one known
        // ChatGPT attribution parameter; unknown/duplicate parameters fail closed.
        let forceLogin=false;
        if(url.pathname==='/owner/review'||url.pathname==='/owner/pdf-review'){
          stage='review_link';
          const p=url.searchParams;
          const tracked=p.has('utm_source');
          if(tracked){
            if(p.getAll('utm_source').length!==1||p.get('utm_source')!=='chatgpt.com')return deny(400);
            p.delete('utm_source');
          }
          if(p.has('reauth')){
            if(p.getAll('reauth').length!==1||p.get('reauth')!=='1')return deny(400);
            forceLogin=true;p.delete('reauth');
          }
          const key=url.pathname==='/owner/pdf-review'?'reviewId':p.has('pdfReviewId')?'pdfReviewId':p.has('draftId')?'draftId':'planId';
          const value=(key==='draftId'?uuid:hex).parse(exact(p,[key])[key]);
          if(forceLogin&&key==='planId')return deny(400);
          const canonical=url.pathname+'?'+key+'='+encodeURIComponent(value);
          // A planId is tied to the original owner session; never rebind it.
          if(key!=='planId')recovery=canonical+'&reauth=1';
          if(tracked)return redirect(res,canonical+(forceLogin?'&reauth=1':''));
        }
        if(url.pathname==='/owner/pdf-review'||url.pathname==='/owner/review'&&url.searchParams.has('pdfReviewId')){
          const real=url.pathname==='/owner/review';
          if(real?!pdfPilot:!pdfLab)return deny(404);
          if(!pdf)return deny(404);
          const key=real?'pdfReviewId':'reviewId';
          const reviewId=hex.parse(exact(url.searchParams,[key])[key]);
          stage='pdf_review';
          if(forceLogin||!token||!sessions.authenticated(token))return loginForm(res,reviewId,source,cookieValue(req.headers.cookie,PRELOGIN),false,'pdf');
          const p=pdf.review(token,reviewId);
          if(p.syntheticOnly!==!pdfPilot||p.reviewId!==reviewId)return deny(403);
          return html(res,200,pdfLabReviewPage(p));
        }
        if(url.pathname==='/owner/review'){
          if(url.searchParams.has('draftId')){
            const draftId=uuid.parse(exact(url.searchParams,['draftId']).draftId);
            stage='draft_review';
            if(forceLogin||!sessions.authenticated(token))return loginForm(res,draftId,source,cookieValue(req.headers.cookie,PRELOGIN));
            if(dispatch?.recover){
              const p=await dispatch.recover(draftId,token);
              if(p){if(!sessions.authenticated(token)||p.expiresAt<=now())return deny(403);return redirect(res,'/owner/dispatch-review?planId='+hex.parse(p.planId));}
            }
            return html(res,200,beginPage(draftId,sessions.issue(token,{purpose:'begin',draftId})));
          }
          stage='commercial_review';
          const planId=hex.parse(exact(url.searchParams,['planId']).planId);
          if(!token||!sessions.authenticated(token))return deny(401);
          const p=await plans.preview(planId,token,now());
          const csrf=sessions.issueReview(token,{planId,draftId:p.draftId,digest:p.digest},p.expiresAt,publish!==undefined);
          return html(res,200,reviewPage(p,csrf.reject,csrf.approve));
        }
        if(url.pathname==='/owner/logout'&&!url.search&&sessions.authenticated(token))return html(res,200,logoutPage(sessions.issue(token,{purpose:'logout'})));
        return deny(404);
      }
      stage='post_guard';
      if(req.method!=='POST'||url.search)return deny(405);
      if(!ownerPostAllowed(req.headers.origin,req.headers['content-type']))return deny(403);
      if(url.pathname==='/owner/login'||url.pathname==='/owner/pdf-login'||url.pathname==='/owner/pdf-storage-login'){
        stage='login';
        const labLogin=url.pathname==='/owner/pdf-login',storageLogin=url.pathname==='/owner/pdf-storage-login';
        if(storageLogin&&!pdfFlow)return deny(404);
        if(labLogin&&!pdfLab)return deny(404);
        const data=await form(req,labLogin||storageLogin?['reviewId','csrf','password']:['draftId','csrf','password'],!labLogin&&!storageLogin&&pdfPilot?['reviewId','csrf','password']:undefined);
        const isPdf='reviewId' in data,kind=storageLogin?'storage':isPdf?'pdf':'draft',field=isPdf?'reviewId':'draftId';
        const target=(isPdf?hex:uuid).parse(data[field]),csrf=hex.parse(data.csrf);
        const ck=cookieValue(req.headers.cookie,PRELOGIN);
        if(!ck||!timingSafeEqual(Buffer.from(ck,'hex'),Buffer.from(csrf,'hex')))return deny(403);
        const key=hash(csrf),challenge=loginChallenges.get(key);
        if(!challenge||challenge.expires<=now()||challenge.kind!==kind||challenge.target!==target||challenge.source!==source)return deny(403);
        loginChallenges.delete(key);
        const authenticated=await sessions.login(data.password);
        if(!authenticated)return loginForm(res,target,source,undefined,true,kind);
        res.setHeader('Set-Cookie',[ownerCookie(authenticated),preCookie('',0)]);
        return redirect(res,storageLogin?'/owner/pdf-storage-start?reviewId='+target:isPdf?pdfLabLocation(target,!!pdfPilot):reviewLocation('draftId',target));
      }
      if(!token||!sessions.authenticated(token))return deny(401);
      if(url.pathname==='/owner/dispatch'){
        if(!dispatch)return deny(404);
        stage='dispatch_confirmation';
        const data=await form(req,['planId','csrf']);
        try{
          const r=ownerDispatchReceiptSchema.parse(await dispatch.dispatch(hex.parse(data.planId),token,hex.parse(data.csrf)));
          return html(res,200,resultPage(r.status==='accepted'?'Envío aceptado por SMTP':'Envío no confirmado',
            'Borrador: '+r.id+' · '+(r.status==='accepted'?'Aceptado por el servidor SMTP; entrega no confirmada.':'Resultado incierto. Consulta el recibo y no repitas el envío.'),true));
        }catch{return html(res,409,resultPage('Envío no confirmado','Consulta el recibo persistente del borrador antes de continuar. No repitas el envío.',true));}
      }
      if(url.pathname==='/owner/pdf-mail-approve'||url.pathname==='/owner/pdf-mail-reject'){
        if(!pdfMail)return deny(404);
        stage='pdf_mail_decision';
        const data=await form(req,['planId','csrf']);
        const planId=hex.parse(data.planId),csrf=hex.parse(data.csrf);
        const decision=url.pathname.endsWith('approve')?'approve':'reject';
        try{
          const r=await pdfMail.plans.decide(planId,token,csrf,decision);
          if(r.request.planId!==planId||r.sent!==false||r.state!==(decision==='approve'?'consumed':'rejected')||
            !sessions.authenticated(token))return deny(403);
          if(decision==='reject')return html(res,200,resultPage('Correo rechazado','No se ha publicado una autorización ni enviado un correo.',true));
          const receipt=publicationReceiptSchema.parse(await pdfMail.publish(r.request));
          if(!r.manifest||receipt.id!==r.request.draftId||receipt.digest!==r.request.digest||receipt.expiresAt!==r.manifest.expiresAt||receipt.expiresAt<=now())throw Error('Invalid approval receipt');
          if(dispatch&&sessions.authenticated(token)){
            try{const p=await dispatch.offer(r.manifest,token);return html(res,200,approvedMailSendLink(hex.parse(p.planId)));}
            catch{return html(res,200,resultPage('Correo con PDF aprobado','Autorización registrada. Confirmación de envío no disponible. No repitas la aprobación.',true));}
          }
          return html(res,200,resultPage('Correo con PDF aprobado','Autorización individual registrada. El envío es una operación separada. No se ha enviado ningún correo.',true));
        }catch{return html(res,409,resultPage('Autorización no confirmada','No repitas la decisión. Comprueba el registro privado. Esta página no ejecuta envíos.',true));}
      }
      if(url.pathname==='/owner/pdf-destination-approve'){
        if(!pdfDestination)return deny(404);
        stage='pdf_destination_decision';
        const data=await form(req,['reviewId','csrf','address']);
        const reviewId=hex.parse(data.reviewId),csrf=hex.parse(data.csrf);
        const address=z.string().regex(/^[0-9.]{7,15}$/).parse(data.address);
        try{
          const r=destinationReceipt.parse(await pdfDestination.approve(reviewId,token,csrf,address));
          if(r.reviewId!==reviewId||r.expiresAt<=now()||!sessions.authenticated(token))throw Error('Invalid readiness receipt');
          return redirect(res,'/owner/pdf-storage-start?reviewId='+reviewId);
        }catch{
          return html(res,409,resultPage('Preparación no confirmada','No repitas la operación. Comprueba el registro privado antes de continuar. No se ha autorizado ningún envío por esta página.',true));
        }
      }
      if(url.pathname==='/owner/pdf-storage-start'){
        if(!pdfFlow)return deny(404);
        const data=await form(req,['reviewId','csrf']);
        const reviewId=hex.parse(data.reviewId);
        await pdfFlow.start(reviewId,token,hex.parse(data.csrf));
        return redirect(res,'/owner/pdf-storage-review?reviewId='+reviewId);
      }
      if(url.pathname==='/owner/pdf-storage-approve'||url.pathname==='/owner/pdf-storage-reject'){
        if(!storage)return deny(404);
        stage='pdf_storage_decision';
        const data=await form(req,['reviewId','csrf']);
        const reviewId=hex.parse(data.reviewId),csrf=hex.parse(data.csrf);
        const decision=url.pathname.endsWith('approve')?'approve':'reject';
        try{
          const r=await storage.decide(reviewId,token,csrf,decision);
          if(r.reviewId!==reviewId||r.state!==(decision==='approve'?'authorized':'rejected')||
             r.attachmentStored!==false||r.approvalCreated!==false||r.sent!==false)return deny(403);
          if(decision==='approve'&&pdfFlow){
            try{
              const receipt=await pdfFlow.store(reviewId,token);
              if(receipt.reviewId!==reviewId||!receipt.attachmentStored||receipt.approvalCreated||receipt.sent)throw Error('Invalid receipt');
              const detail='SHA-256: '+receipt.attachment.sha256+' · '+receipt.attachment.size+' bytes.';
              if(pdfMail&&sessions.authenticated(token)){
                // Storage success remains success even if beginning the separate
                // email review fails. Never repeat the storage operation.
                try{
                  const p=await pdfMail.plans.begin(receipt,token);
                  if(!sessions.authenticated(token))throw Error('Session expired');
                  return html(res,200,pdfStoredMailLink(hex.parse(p.planId),detail));
                }catch{return html(res,200,resultPage('PDF almacenado',detail+' Revisión comercial no disponible. No repitas el almacenamiento. No se ha aprobado ni enviado ningún correo.',true));}
              }
              return html(res,200,resultPage('PDF almacenado',detail+' No se ha aprobado ni enviado ningún correo.',true));
            }catch{
              return html(res,409,resultPage('Almacenamiento no confirmado','No repitas la operación. Comprueba el recibo persistente antes de continuar. Esta página no autoriza ni envía correos.',true));
            }
          }
          return html(res,200,resultPage(decision==='approve'?'Almacenamiento autorizado':'Almacenamiento rechazado',
            decision==='approve'?'La autorización específica se ha registrado. Todavía no se ha descargado ni almacenado ningún PDF por esta ruta. No se ha aprobado ni enviado ningún correo.':'La revisión de almacenamiento se ha cerrado. No se ha descargado ni almacenado ningún PDF por esta ruta, ni aprobado ni enviado ningún correo.',true));
        }catch{return deny(403);}
      }
      const labDecision=url.pathname==='/owner/pdf-approve'||url.pathname==='/owner/pdf-reject';
      const commercialDecision=url.pathname==='/owner/approve'||url.pathname==='/owner/reject';
      let commercialForm:Record<string,string>|undefined;
      if(labDecision||commercialDecision){
        if(labDecision&&!pdfLab)return deny(404);
        if(!labDecision&&!pdfPilot&&url.pathname==='/owner/approve'&&!publish)return deny(404);
        stage='decision';
        const data=await form(req,labDecision?['reviewId','csrf']:['planId','draftId','digest','csrf'],commercialDecision&&pdfPilot?['reviewId','csrf']:undefined);
        if('reviewId' in data){
          if(!pdf)return deny(404);
          const reviewId=hex.parse(data.reviewId),decision=url.pathname.endsWith('approve')?'approve':'reject';
          try{
            const r=await pdf.decide(token,data.csrf,reviewId,decision);
            if(r.syntheticOnly!==!pdfPilot||r.decision!==decision)return deny(403);
            if(!r.syntheticOnly){
              if(r.decision==='reject')return html(res,200,resultPage('Diagnóstico rechazado','No se ha descargado ningún PDF.',true));
              if(!('result' in r))return deny(403);
              console.info('MAIL_OWNER_PDF_DIGEST_CONFIRMED');
            return html(res,200,resultPage('Integridad PDF verificada','SHA-256: '+r.result.sha256+' · '+r.result.size+' bytes. No se ha almacenado ni enviado ningún documento.',true));
            }
            return html(res,200,resultPage(decision==='approve'?'Diagnóstico sintético autorizado':'Diagnóstico sintético rechazado','No se ha descargado ningún PDF real, creado una aprobación comercial ni enviado un correo.',true));
          }catch{return deny(403);}
        }
        commercialForm=data;
      }
      if(url.pathname==='/owner/begin'){
        const data=await form(req,['draftId','csrf']),draftId=uuid.parse(data.draftId);
        if(!sessions.consume(token,data.csrf,{purpose:'begin',draftId}))return deny(403);
        const p=await plans.begin(draftId,token,now());
        return redirect(res,reviewLocation('planId',p.planId));
      }
      if(url.pathname==='/owner/approve'){
        if(!publish)return deny(404);
        const d=commercialForm;if(!d)return deny(400);
        const planId=hex.parse(d.planId),draftId=uuid.parse(d.draftId),digest=hex.parse(d.digest);
        if(!sessions.consume(token,d.csrf,{purpose:'decide',decision:'approve',planId,draftId,digest}))return deny(403);
        const decision=await plans.decide({planId,draftId,digest,decision:'approve'},token,now());
        if(decision.state!=='consumed')throw Error('Unexpected decision');
        // Plan consumed before the only publication attempt. A lost response
        // cannot be treated as a rejection or an instruction to retry.
        try{
          const receipt=publicationReceiptSchema.parse(await publish({planId,draftId,digest}));
          if(receipt.id!==draftId||receipt.digest!==digest||receipt.expiresAt!==decision.manifest.expiresAt||receipt.expiresAt<=now())throw Error('Receipt mismatch');
          if(dispatch&&sessions.authenticated(token)){
            try{const p=await dispatch.offer(decision.manifest,token);return html(res,200,approvedMailSendLink(hex.parse(p.planId)));}
            catch{return html(res,200,resultPage('Correo aprobado','Autorización registrada. Confirmación de envío no disponible. No repitas la aprobación.',true));}
          }
          return html(res,200,resultPage('Correo aprobado','La autorización exacta se ha registrado. Esta página no ha enviado ningún correo. El envío debe solicitarse por separado antes de la caducidad.',true));
        }catch{
          return html(res,409,resultPage('Autorización no confirmada','No repitas la aprobación. Comprueba el registro de autorización existente antes de continuar. Esta página no ejecuta envíos.',true));
        }
      }
      if(url.pathname==='/owner/reject'){
        const d=commercialForm;if(!d)return deny(400);
        const planId=hex.parse(d.planId),draftId=uuid.parse(d.draftId),digest=hex.parse(d.digest);
        if(!sessions.consume(token,d.csrf,{purpose:'decide',decision:'reject',planId,draftId,digest}))return deny(403);
        const result=await plans.decide({planId,draftId,digest,decision:'reject'},token,now());
        if(result.state!=='rejected')throw Error('Unexpected decision');
        return html(res,200,resultPage('Revisión rechazada','El plan de revisión se ha cerrado. El borrador reservado permanece intacto y no se ha enviado.',true));
      }
      if(url.pathname==='/owner/logout'){
        const d=await form(req,['csrf']);
        if(!sessions.logout(token,d.csrf))return deny(403);
        res.setHeader('Set-Cookie',clearOwnerCookie());return html(res,200,resultPage('Sesión cerrada','Puedes cerrar esta ventana.'));
      }
      // No other owner actions are exposed.
      return deny(404);
    })().catch(()=>{if(!res.headersSent)deny(400);else res.end();});
  });
  server.maxConnections=16;server.keepAliveTimeout=5000;
  return server;
}
