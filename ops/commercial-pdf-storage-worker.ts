// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Disabled production candidate. Invoked only by the authenticated fixed Unix broker.
// No SMTP, approval publication, direct ledger or gateway credentials.
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {CommercialStorageWorker} from '../src/commercial-pdf-worker.ts';
import {COMMERCIAL_PDF_STAGE,stageCommercialPdf} from '../src/commercial-pdf-stage.ts';
import {checkCommercialStorageConfig,parseCommercialStorageConfig} from '../src/commercial-pdf-storage-permit.ts';
import {createOwnerDraftClient} from '../src/owner-draft-reader.ts';
import {retrieveChatGPTPdfPinned} from '../src/chatgpt-pdf-download.ts';
const STATE='/var/lib/mail-manager-pdf-storage',DRAFT_SOCKET='/run/mail-pdf-storage/draft.sock';
const deny=()=>Error('Commercial storage worker unavailable.');
function readBounded(fd:number,max:number){
  const buf=Buffer.alloc(max+1);let n=0;
  try{
    while(n<=max){const k=readSync(fd,buf,n,max+1-n,null);if(!k)break;n+=k;if(n>max)throw deny();}
    return Buffer.from(buf.subarray(0,n));
  }finally{buf.fill(0);}
}
function credential(dir:string,name:string,max:number){
  const fd=openSync(dir+'/'+name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size<1||s.size>max||(s.mode&0o022)!==0)throw deny();
    const b=readBounded(fd,max);if(b.length!==s.size){b.fill(0);throw deny();}return b;
  }finally{closeSync(fd);}
}
function privateDir(path:string,uid:number){const s=lstatSync(path);if(!s.isDirectory()||s.uid!==uid||(s.mode&0o7777)!==0o700)throw deny();}
function json(bytes:Buffer){try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}finally{bytes.fill(0);}}
function openState(uid:number){
  const path=STATE+'/receipts.sqlite';
  try{const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(fd);}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  for(const suffix of ['','-journal','-wal','-shm']){
    try{const s=lstatSync(path+suffix);if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&0o7777)!==0o600||suffix==='-wal'||suffix==='-shm')throw deny();}
    catch(e){if(!suffix||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  const db=new DatabaseSync(path,{allowExtension:false});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;');if(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw deny();return db;}
  catch(e){db.close();throw e;}
}
async function main(){
  const uid=process.getuid?.(),dir=process.env.CREDENTIALS_DIRECTORY;
  if(!uid||process.argv.length!==2||process.env.MAIL_COMMERCIAL_STORAGE_ENABLED!=='1'||
     !dir||!/^\/run\/credentials\/mail-commercial-pdf-storage@[^/]+\.service$/.test(dir))throw deny();
  process.umask(0o077);
  privateDir(STATE,uid);privateDir(COMMERCIAL_PDF_STAGE,uid);
  const parent=lstatSync('/run/mail-pdf-storage'),sock=lstatSync(DRAFT_SOCKET);
  if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o7777)!==0o755||
    !sock.isSocket()||sock.uid!==0||(sock.mode&0o7777)!==0o660||!process.getgroups?.().includes(sock.gid))throw deny();
  const permit=parseCommercialStorageConfig(json(credential(dir,'permit.json',4096)));
  const key=credential(dir,'worker.key',32);
  try{
    if(key.length!==32)throw deny();
    const request=json(readBounded(0,16384)),db=openState(uid);
    try{
      const worker=new CommercialStorageWorker(db,key,createOwnerDraftClient(DRAFT_SOCKET),
        async(reference,binding,deadline,active,progress)=>{
          const p=checkCommercialStorageConfig(permit,reference,binding,deadline);
          const controller=new AbortController();
          const timer=setInterval(()=>{try{if(!active()||Date.now()>=deadline)controller.abort();}catch{controller.abort();}},25);
          try{
            if(!active())throw deny();
            const r=await retrieveChatGPTPdfPinned(reference,{host:p.host,expiresAt:deadline},p.address,binding.attachment.sha256,controller.signal,progress);
            progress('download-size');
            if(!active()||controller.signal.aborted||Date.now()>=deadline||r.size!==binding.attachment.size){r.bytes.fill(0);throw deny();}
            return r.bytes;
          }finally{clearInterval(timer);controller.abort();}
        },(binding,bytes,now)=>stageCommercialPdf(COMMERCIAL_PDF_STAGE,uid,binding,bytes,now));
      // The parent broker kills this process on peer disconnect or timeout.
      const result=await worker.execute(request,()=>Date.now()<permit.expiresAt);
      process.stdout.write(JSON.stringify(result));
    }finally{db.close();}
  }finally{key.fill(0);}
}
try{await main();}catch{process.stderr.write('COMMERCIAL_PDF_STORAGE_REJECTED\n');process.exitCode=1;}
