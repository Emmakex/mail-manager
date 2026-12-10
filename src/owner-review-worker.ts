// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private production candidate. Loopback only; not a public MCP endpoint.
import {fstatSync,readFileSync} from 'node:fs';
import {syntheticCommercialReader,syntheticCommercialDraft} from './commercial-pdf-synthetic-draft.ts';
import {CommercialPdfConsent} from './commercial-pdf-consent.ts';
import {ReusableCommercialPdfOwner} from './commercial-pdf-reusable-owner.ts';
import {CommercialPdfReadyLease,readCommercialPdfReady} from './commercial-pdf-private-handoff.ts';
import {CommercialPdfCapturedFlow,parseCommercialPdfCapturePolicy,type CommercialPdfCaptureReceipt} from './commercial-pdf-captured-flow.ts';
import {CommercialPdfDynamicFlow} from './commercial-pdf-dynamic-flow.ts';
import {CommercialPdfStorageFlow} from './commercial-pdf-storage-flow.ts';
import {makeCommercialPdfIntake} from './commercial-pdf-intake.ts';
import {makePdfCommercialIntakeSocket,makePdfCommercialCaptureSocket,COMMERCIAL_OWNER_SOCKET} from './commercial-pdf-intake-socket.ts';
import {dispatchCommercialStorageUnix} from './commercial-pdf-storage-channel.ts';
import {parseCommercialStorageConfig} from './commercial-pdf-storage-permit.ts';
import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,chmodSync,fsyncSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import {readSystemdOwnerVerifier} from './owner-credential.ts';
import {OwnerSessions,verifyOwnerPassword} from './owner-review-session.ts';
import {persistentOwnerLoginBudget} from './owner-login-budget.ts';
import {RemoteOwnerReviewPlans} from './owner-review-plans.ts';
import {createOwnerDraftClient,OWNER_DRAFT_SOCKET} from './owner-draft-reader.ts';
import {createOwnerApprovalClient,OWNER_APPROVAL_SOCKET,createOwnerAttachmentApprovalClient,OWNER_ATTACHMENT_APPROVAL_SOCKET} from './owner-approval-client.ts';
import {OwnerAttachmentApproval} from './owner-attachment-approval.ts';
import {OwnerDispatchPlans} from './owner-dispatch-plans.ts';
import {OwnerDispatchRecovery} from './owner-dispatch-recovery.ts';
import {createOwnerDispatchClient,OWNER_DISPATCH_SOCKET} from './owner-dispatch-client.ts';
import {makeOwnerReviewHttp,type OwnerPdfDestinationApi,type OwnerPdfMailApi} from './owner-review-http.ts';
import {createPermanentPdfClient,previewPermanentPdfDestination,closePermanentPdfReview,PERMANENT_PDF_SOCKET} from './commercial-pdf-permanent-client.ts';
import {previewOwnerPdfDestination,authorizeOwnerPdfDestination} from './commercial-pdf-owner-destination.ts';
import {PdfOwnerPilot} from './pdf-owner-pilot.ts';
import {readOwnerPdfPilotOffer,readReviewedPdfPilotPermit} from './pdf-pilot-owner-credential.ts';
import {makePdfPilotIntakeSocket,PILOT_OWNER_SOCKET} from './pdf-pilot-intake-socket.ts';
import {createPdfReceiptWriter} from './pdf-pilot-receipts.ts';
import {dispatchPdfPilot} from './pdf-pilot-dispatch.ts';

const STATE='/var/lib/mail-manager-owner',PORT=18084;
let stage='IDENTITY';
function main(){
  const uid=process.getuid?.(),gid=process.getgid?.();
  if(!uid||!gid||process.argv.length!==2)throw Error('Dedicated non-root service required');
  process.umask(0o077);
  stage='FEATURE';
  const flag=process.env.MAIL_OWNER_APPROVAL_ENABLED??'0';
  if(flag!=='0'&&flag!=='1')throw Error('Invalid approval setting');
  function socket(path:string){
    const s=lstatSync(path);
    if(!s.isSocket()||s.uid!==0||s.gid!==gid||(s.mode&0o777)!==0o660)throw Error('Unsafe owner socket');
  }
  const edge=process.env.MAIL_OWNER_EDGE_SOURCE_REQUIRED??'0';
  if(edge!=='0'&&edge!=='1')throw Error('Invalid edge setting');
  stage='DRAFT_SOCKET';
  socket(OWNER_DRAFT_SOCKET);
  stage='APPROVAL_SOCKET';
  if(flag==='1')socket(OWNER_APPROVAL_SOCKET);
  stage='STATE_DIRECTORY';
  const dir=lstatSync(STATE);
  if(!dir.isDirectory()||dir.uid!==uid||dir.gid!==gid||(dir.mode&0o777)!==0o700)throw Error('Unsafe review state');
  stage='CREDENTIAL_DIRECTORY';
  const creds=process.env.CREDENTIALS_DIRECTORY;
  if(creds!=='/run/credentials/mail-owner-web.service')throw Error('Systemd credential required');
  stage='CREDENTIAL_FILE';
  const verifier=readSystemdOwnerVerifier(join(creds,'owner-verifier.json'),uid);
  console.log('MAIL_OWNER_WEB_CREDENTIAL_OK');
  stage='STATE_DATABASE';
  const path=join(STATE,'review.sqlite');
  try{const initial=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(initial);}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  for(const suffix of ['','-wal','-shm','-journal']){
    try{
      const s=lstatSync(path+suffix);
      if(!s.isFile()||s.uid!==uid||s.gid!==gid||s.nlink!==1||(s.mode&0o077)!==0)throw Error('Unsafe owner database');
    }catch(e){if(!suffix||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  stage='DATABASE_OPEN';
  const db=new DatabaseSync(path,{allowExtension:false});
  try{
    stage='DATABASE_SCHEMA';
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;');
    if(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw Error('Unexpected review journal mode');
    const sessions=new OwnerSessions(p=>verifyOwnerPassword(verifier,p),Date.now,persistentOwnerLoginBudget(db));
    const plans=new RemoteOwnerReviewPlans(db,createOwnerDraftClient(),s=>sessions.authenticated(s));
    stage='PDF_PILOT_SETUP';
    const pilotFlag=process.env.MAIL_OWNER_PDF_PILOT??'0';
    if(pilotFlag!=='0'&&pilotFlag!=='1')throw Error('Invalid PDF pilot setting');
    let pilot:PdfOwnerPilot|undefined,intake:ReturnType<typeof makePdfPilotIntakeSocket>|undefined;
    if(pilotFlag==='1'){
      if(edge!=='1')throw Error('Restricted owner edge required');
      const parent=lstatSync('/run/mail-pdf-pilot'),priv=lstatSync('/run/mail-pdf-pilot/owner');
      if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o777)!==0o755||!priv.isDirectory()||priv.uid!==uid||(priv.mode&0o777)!==0o700)throw Error('Unsafe PDF pilot state');
      const offer=readOwnerPdfPilotOffer();
      pilot=new PdfOwnerPilot(sessions,offer,dispatchPdfPilot,()=>{
        const fd=openSync('/run/mail-pdf-pilot/owner/'+offer.pilotId+'.offered',constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
        try{writeSync(fd,'consumed\n');fsyncSync(fd);}finally{closeSync(fd);}
        const d=openSync('/run/mail-pdf-pilot/owner',constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
        try{fsyncSync(d);}finally{closeSync(d);}
      },readReviewedPdfPilotPermit,host=>{
        const fd=openSync('/run/mail-pdf-pilot/owner/observed-host',constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
        try{writeSync(fd,host+'\n');fsyncSync(fd);}finally{closeSync(fd);}
      },createPdfReceiptWriter());
      intake=makePdfPilotIntakeSocket(pilot);
    }
    stage='COMMERCIAL_PDF_SETUP';
    const storageFlag=process.env.MAIL_OWNER_COMMERCIAL_PDF??'0';
    if(storageFlag!=='0'&&storageFlag!=='1'||storageFlag==='1'&&(pilot||edge!=='1'))throw Error('Separate storage mode required');
    const syntheticFlag=process.env.MAIL_OWNER_COMMERCIAL_SYNTHETIC??'0';
    if(syntheticFlag!=='0'&&syntheticFlag!=='1'||syntheticFlag==='1'&&storageFlag!=='1')throw Error('Invalid synthetic mode');
    const captureFlag=process.env.MAIL_OWNER_COMMERCIAL_CAPTURE??'0';
    const permanentFlag=process.env.MAIL_OWNER_COMMERCIAL_PERMANENT??'0';
    if(permanentFlag!=='0'&&permanentFlag!=='1'||permanentFlag==='1'&&(captureFlag!=='1'||storageFlag!=='1'||syntheticFlag!=='0'||edge!=='1'))throw Error('Separate permanent mode required');
    if(captureFlag!=='0'&&captureFlag!=='1'||captureFlag==='1'&&(storageFlag!=='1'||syntheticFlag!=='1'&&permanentFlag!=='1'))throw Error('Separate capture mode required');
    const bindFlag=process.env.MAIL_OWNER_COMMERCIAL_CAPTURE_BIND??'0';
    if(bindFlag!=='0'&&bindFlag!=='1'||bindFlag==='1'&&captureFlag!=='1')throw Error('Separate capture binding mode required');
    if(permanentFlag==='1'&&bindFlag!=='1')throw Error('Permanent binding required');
    const reusableFlag=process.env.MAIL_OWNER_COMMERCIAL_REUSABLE??'0';
    if(!['0','1'].includes(reusableFlag)||reusableFlag==='1'&&permanentFlag!=='1')throw Error('Separate reusable mode required');
    const pdfMailFlag=process.env.MAIL_OWNER_PDF_MAIL_APPROVAL??'0';
    if(!['0','1'].includes(pdfMailFlag)||pdfMailFlag==='1'&&(reusableFlag!=='1'||flag!=='1'||edge!=='1'))throw Error('Separate attachment approval mode required');
    const dispatchFlag=process.env.MAIL_OWNER_DISPATCH_ENABLED??'0';
    if(!['0','1'].includes(dispatchFlag)||dispatchFlag==='1'&&(pdfMailFlag!=='1'||flag!=='1'||edge!=='1'))throw Error('Separate owner dispatch mode required');
    let dispatch:OwnerDispatchPlans|undefined;
    let pdfMail:OwnerPdfMailApi|undefined;
    let destination:OwnerPdfDestinationApi|undefined;
    let destinationKey:Buffer|undefined;
    const storageUidText=process.env.MAIL_OWNER_COMMERCIAL_STORAGE_UID??'';
    const storageUid=Number(storageUidText);
    if(bindFlag==='1'&&(!/^[1-9][0-9]*$/.test(storageUidText)||!Number.isSafeInteger(storageUid)||storageUid>=4294967295||storageUid===uid))throw Error('Distinct storage identity required');
    let readyLease:CommercialPdfReadyLease|undefined;
    let capturedFlow:CommercialPdfCapturedFlow|undefined;
    let syntheticDb:DatabaseSync|undefined;
    let flow:(Pick<CommercialPdfStorageFlow,'previewStart'|'start'|'review'|'decide'|'store'> & {close:()=>void})|undefined,storageIntake:ReturnType<typeof makePdfCommercialIntakeSocket>|undefined;
    if(storageFlag==='1'){
      const parent=lstatSync('/run/mail-pdf-storage'),priv=lstatSync('/run/mail-pdf-storage/owner');
      if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o7777)!==0o755||!priv.isDirectory()||priv.uid!==uid||(priv.mode&0o7777)!==0o700)throw Error('Unsafe storage intake state');
      if(captureFlag==='0')socket('/run/mail-pdf-storage/worker.sock');
      else if(reusableFlag==='0'){try{lstatSync('/run/mail-pdf-storage/worker.sock');throw Error('Capture requires absent worker socket');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
      function credential(name:string,max:number){
        const fd=openSync(join(creds!,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
          const info=fstatSync(fd);
          if(!info.isFile()||info.size<1||info.size>max||(info.mode&0o022)!==0)throw Error('Unsafe credential');
          const bytes=readFileSync(fd);if(bytes.length!==info.size||bytes.length>max){bytes.fill(0);throw Error('Credential size');}return bytes;
        }finally{closeSync(fd);}
      }
      if(reusableFlag==='1'){
        socket(PERMANENT_PDF_SOCKET);
        const workerKey=credential('storage-worker.key',32),signingKey=credential('destination.key',32);
        try{
          const readDraft=createOwnerDraftClient(),consent=new CommercialPdfConsent(db,sessions,readDraft);
          const reusable=new ReusableCommercialPdfOwner(db,sessions,consent,{
            readDraft,
            publish(policy,receipt){
              const parent='/run/mail-pdf-storage/owner';
              for(const [suffix,value] of [['policy',policy],['capture',receipt]] as const){
                const path=parent+'/'+receipt.reviewId+'.'+suffix+'.json';
                const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
                try{writeSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
              }
              const d=openSync(parent,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
              try{fsyncSync(d);}finally{closeSync(d);}
            },
            readReady:(policy,receipt)=>readCommercialPdfReady(policy,receipt,uid,gid,storageUid),
            preview:previewPermanentPdfDestination,provision:createPermanentPdfClient(),finish:closePermanentPdfReview,
            dispatch:dispatchCommercialStorageUnix
          },workerKey,signingKey);
          flow=reusable;destination=reusable;storageIntake=makePdfCommercialCaptureSocket(reusable);
          if(pdfMailFlag==='1'){
            socket(OWNER_ATTACHMENT_APPROVAL_SOCKET);
            pdfMail={plans:new OwnerAttachmentApproval(db,sessions,readDraft),publish:createOwnerAttachmentApprovalClient()};
            if(dispatchFlag==='1'){
              socket(OWNER_DISPATCH_SOCKET);
              const dispatchKey=credential('dispatch.key',32);
              try{
                if(dispatchKey.length!==32||dispatchKey.equals(workerKey)||dispatchKey.equals(signingKey))throw Error('Separate dispatch credential required');
                const recoveryFlag=process.env.MAIL_OWNER_DISPATCH_RECOVERY??'0';
                if(!['0','1'].includes(recoveryFlag))throw Error('Invalid recovery setting');
                let recovery:OwnerDispatchRecovery|undefined;
                if(recoveryFlag==='1'){
                  const raw=credential('dispatch-recovery.json',4096);
                  try{recovery=new OwnerDispatchRecovery(db,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)));}finally{raw.fill(0);}
                }
                dispatch=new OwnerDispatchPlans(sessions,readDraft,createOwnerDispatchClient(),dispatchKey,Date.now,recovery);
              }finally{dispatchKey.fill(0);}
            }
          }
        }finally{workerKey.fill(0);signingKey.fill(0);}
      }else{
      const bytes=credential('storage-permit.json',4096);
      let config:ReturnType<typeof parseCommercialStorageConfig>|ReturnType<typeof parseCommercialPdfCapturePolicy>;
      try{const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));config=captureFlag==='1'?parseCommercialPdfCapturePolicy(raw,Date.now()):parseCommercialStorageConfig(raw);}finally{bytes.fill(0);}
      if(syntheticFlag==='1'){
        const fixture=syntheticCommercialDraft();
        if(config.binding.draftId!==fixture.id||config.binding.draftDigest!==fixture.digest)throw Error('Synthetic binding mismatch');
        const p='/run/mail-pdf-storage/owner/synthetic-review.sqlite';
        // Refuse restart/reuse within a one-shot pilot; original state remains untouched.
        const fd=openSync(p,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(fd);
        syntheticDb=new DatabaseSync(p,{allowExtension:false});
        syntheticDb.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
        if(syntheticDb.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw Error('Synthetic journal');
      }
      const key=credential('storage-worker.key',32);
      const burn=()=>{
        const fd=openSync('/run/mail-pdf-storage/owner/'+config.binding.reviewId+'.offered',constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
        try{writeSync(fd,'consumed\n');fsyncSync(fd);}finally{closeSync(fd);}
        const d=openSync('/run/mail-pdf-storage/owner',constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
        try{fsyncSync(d);}finally{closeSync(d);}
      };
      try{
        const consent=new CommercialPdfConsent(syntheticDb??db,sessions,syntheticFlag==='1'?syntheticCommercialReader():createOwnerDraftClient());
        if(config.purpose==='commercial-pdf-capture-v1'){
          const policy=config;
          let captureReceipt:CommercialPdfCaptureReceipt|undefined;
          const captured=new CommercialPdfCapturedFlow(policy,consent,sessions,key,async(r,active)=>{
            if(bindFlag!=='1'||!readyLease)throw Error('Capture-only mode');
            readyLease.assertReady();
            // The existing channel cancels if the owner session expires or
            // the root readiness lease is revoked while bytes are in flight.
            return dispatchCommercialStorageUnix(r,()=>active()&&readyLease?.active()===true);
          },burn);
          capturedFlow=captured;
          if(bindFlag==='1'){
            const lease=new CommercialPdfReadyLease(captured,()=>{
              if(!captureReceipt)throw Error('No captured reference');
              return readCommercialPdfReady(policy,captureReceipt,uid,gid,storageUid);
            });
            readyLease=lease;
            if(permanentFlag==='1'){
              socket(PERMANENT_PDF_SOCKET);
              destinationKey=credential('destination.key',32);
              if(destinationKey.length!==32)throw Error('Invalid destination credential');
              const signingKey=destinationKey,send=createPermanentPdfClient();
              let pending:{inputs:Parameters<typeof previewOwnerPdfDestination>[2];address:string}|undefined;
              let attempted=false,busy=false,confirmed=false;
              destination={
                async preview(id,token){
                  if(id!==policy.binding.reviewId||!captureReceipt||!sessions.authenticated(token)||busy)throw Error('Destination unavailable');
                  if(confirmed){readCommercialPdfReady(policy,captureReceipt,uid,gid,storageUid);return null;}
                  if(attempted)throw Error('Reconciliation required');
                  busy=true;
                  try{
                    const r=await previewPermanentPdfDestination(id);
                    if(!sessions.authenticated(token)||r.snapshot.host!==captureReceipt.referenceHost)throw Error('Destination unavailable');
                    const inputs={policy,capture:captureReceipt,hosts:[r.snapshot.host],snapshot:r.snapshot};
                    const view=previewOwnerPdfDestination(sessions,token,inputs,r.address);
                    if(view.plan.expiresAt!==r.expiresAt)throw Error('Destination mismatch');
                    pending={inputs,address:r.address};return view;
                  }finally{busy=false;}
                },
                async approve(id,token,csrf,address){
                  if(busy||attempted||id!==policy.binding.reviewId||!pending||address!==pending.address||!sessions.authenticated(token))throw Error('Destination unavailable');
                  const grant=authorizeOwnerPdfDestination(sessions,token,csrf,pending.inputs,address,signingKey);
                  attempted=true;pending=undefined;busy=true;
                  try{
                    const r=await send(id,grant);
                    if(!captureReceipt||!sessions.authenticated(token))throw Error('Reconciliation required');
                    readCommercialPdfReady(policy,captureReceipt,uid,gid,storageUid);
                    confirmed=true;return r;
                  }finally{busy=false;}
                }
              };
            }
            const check=(id:string,token:unknown)=>{
              if(id!==policy.binding.reviewId||!sessions.authenticated(token))throw Error('Invalid storage review');
            };
            flow={
              previewStart(id,token){check(id,token);lease.bind();return captured.previewStart(id,token);},
              async start(id,token,csrf){check(id,token);lease.assertReady();return captured.start(id,token,csrf);},
              async review(id,token){check(id,token);lease.assertReady();return captured.review(id,token);},
              async decide(id,token,csrf,decision){
                check(id,token);lease.assertReady();const result=await captured.decide(id,token,csrf,decision);
                if(result.state==='rejected')lease.close();
                return result;
              },
              async store(id,token){
                check(id,token);lease.assertReady();
                try{return await captured.store(id,token);}finally{lease.close();}
              },
              close(){lease.close();}
            };
          }
          storageIntake=makePdfCommercialCaptureSocket({capture(raw){
            try{
              const receipt=captured.capture(raw);
              // Redacted receipt only, root-readable via the existing private
              // owner directory. No signed URL or file identifier on disk.
              const file='/run/mail-pdf-storage/owner/'+receipt.reviewId+'.capture.json';
              const fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
              try{writeSync(fd,JSON.stringify(receipt)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
              const dir=openSync('/run/mail-pdf-storage/owner',constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
              try{fsyncSync(dir);}finally{closeSync(dir);}
              captureReceipt=receipt;
              return receipt;
            }catch{readyLease?.close();captured.close();throw Error('Capture not confirmed');}
          }});
        }else if(config.purpose==='commercial-pdf-storage-policy-v1'){
          const dynamic=new CommercialPdfDynamicFlow(config,consent,sessions,key,dispatchCommercialStorageUnix,burn,Date.now,code=>console.error('COMMERCIAL_PDF_INTAKE_'+code));
          flow=dynamic;storageIntake=makePdfCommercialIntakeSocket(dynamic);
        }else{
          const exact=new CommercialPdfStorageFlow(config,consent,sessions,key,dispatchCommercialStorageUnix);
          flow=exact;storageIntake=makePdfCommercialIntakeSocket(makeCommercialPdfIntake(config,exact,burn));
        }
      }finally{key.fill(0);}
      }
    }
    stage='HTTP_SETUP';
    const server=makeOwnerReviewHttp(sessions,plans,Date.now,flag==='1'?createOwnerApprovalClient():undefined,edge==='1',undefined,pilot,undefined,flow,destination,pdfMail,dispatch);
    let stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;dispatch?.close();destinationKey?.fill(0);pilot?.close();intake?.close();flow?.close();capturedFlow?.close();storageIntake?.close();server.close(()=>{syntheticDb?.close();db.close();});server.closeAllConnections();};
    server.once('error',()=>{console.error('MAIL_OWNER_WEB_FAILED_STAGE=LISTEN');process.exitCode=1;stop();});
    for(const sig of ['SIGINT','SIGTERM'] as const)process.once(sig,stop);
    stage='LISTEN';
    const listen=()=>server.listen(PORT,'127.0.0.1',()=>console.log(flag==='1'?'MAIL_OWNER_WEB_PRIVATE_APPROVAL_READY':'MAIL_OWNER_WEB_PRIVATE_READ_READY'));
    if(storageIntake){
      storageIntake.server.once('error',()=>{console.error('MAIL_OWNER_STORAGE_INTAKE_FAILED');process.exitCode=1;stop();});
      storageIntake.server.listen(COMMERCIAL_OWNER_SOCKET,()=>{try{chmodSync(COMMERCIAL_OWNER_SOCKET,0o600);listen();}catch{process.exitCode=1;stop();}});
    }else if(intake){
      intake.server.once('error',()=>{console.error('MAIL_OWNER_PDF_PILOT_SOCKET_FAILED');process.exitCode=1;stop();});
      intake.server.listen(PILOT_OWNER_SOCKET,()=>{
        try{chmodSync(PILOT_OWNER_SOCKET,0o600);listen();}catch{process.exitCode=1;stop();}
      });
    }else listen();
  }catch(e){db.close();throw e;}
}
try{main();}catch{console.error('MAIL_OWNER_WEB_FAILED_STAGE='+stage);process.exitCode=1;}
