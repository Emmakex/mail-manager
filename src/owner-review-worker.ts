// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Private production candidate. Loopback only; not a public MCP endpoint.
import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readSystemdOwnerVerifier} from './owner-credential.ts';
import {OwnerSessions,verifyOwnerPassword} from './owner-review-session.ts';
import {persistentOwnerLoginBudget} from './owner-login-budget.ts';
import {RemoteOwnerReviewPlans} from './owner-review-plans.ts';
import {createOwnerDraftClient,OWNER_DRAFT_SOCKET} from './owner-draft-reader.ts';
import {createOwnerApprovalClient,OWNER_APPROVAL_SOCKET} from './owner-approval-client.ts';
import {makeOwnerReviewHttp} from './owner-review-http.ts';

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
    stage='HTTP_SETUP';
    const server=makeOwnerReviewHttp(sessions,plans,Date.now,flag==='1'?createOwnerApprovalClient():undefined,edge==='1');
    let stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;server.close(()=>db.close());server.closeAllConnections();};
    server.once('error',()=>{console.error('MAIL_OWNER_WEB_FAILED_STAGE=LISTEN');process.exitCode=1;stop();});
    for(const sig of ['SIGINT','SIGTERM'] as const)process.once(sig,stop);
    stage='LISTEN';
    server.listen(PORT,'127.0.0.1',()=>console.log(flag==='1'?'MAIL_OWNER_WEB_PRIVATE_APPROVAL_READY':'MAIL_OWNER_WEB_PRIVATE_READ_READY'));
  }catch(e){db.close();throw e;}
}
try{main();}catch{console.error('MAIL_OWNER_WEB_FAILED_STAGE='+stage);process.exitCode=1;}
