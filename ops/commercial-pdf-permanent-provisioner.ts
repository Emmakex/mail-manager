// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Permanent private root-side entrypoint. Inert until a separately reviewed
// installation supplies the fixed protected directories, socket and root lock.
// No public HTTP/MCP endpoint, SMTP, shell commands or caller-controlled paths.
import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import * as z from 'zod/v4';
import {createPermanentSystemdPlatform} from './commercial-pdf-job-systemd.ts';
import {CommercialPdfProvisionJournal} from '../src/commercial-pdf-provision-journal.ts';
import {PermanentCommercialPdfLifecycle} from '../src/commercial-pdf-permanent-lifecycle.ts';
import {PrivatePdfProvisioner,type PrivatePdfProvisionBoundary} from '../src/commercial-pdf-private-provisioner.ts';
import {createOwnerDraftClient} from '../src/owner-draft-reader.ts';
const ROOT='/opt/mail-manager-pdf-storage/current',RUN='/run/mail-pdf-storage',STATE='/var/lib/mail-manager-pdf-provisioner';
const deny=()=>Error('Commercial PDF private operation unavailable; reconcile.');
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const input=z.strictObject({reviewId:hex,envelope:z.unknown()});
function dir(path:string,uid:number,gid:number,mode:number){
  const s=lstatSync(path);if(!s.isDirectory()||s.uid!==uid||s.gid!==gid||(s.mode&0o7777)!==mode)throw deny();
}
function bounded(fd:number,limit:number){
  const bytes=Buffer.alloc(limit+1);let n=0;
  try{while(n<=limit){const k=readSync(fd,bytes,n,limit+1-n,null);if(!k)break;n+=k;if(n>limit)throw deny();}
    return Buffer.from(bytes.subarray(0,n));}
  finally{bytes.fill(0);}
}
function read(path:string,max:number,uid=0,gid=0,mode=0o600){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd);
    if(!before.isFile()||before.uid!==uid||before.gid!==gid||before.nlink!==1||(before.mode&0o7777)!==mode||before.size<1||before.size>max)throw deny();
    const b=bounded(fd,max),after=fstatSync(fd);
    if(b.length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1){b.fill(0);throw deny();}
    return b;
  }finally{closeSync(fd);}
}
function json(b:Buffer){try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}finally{b.fill(0);}}
function identity(name:string,flag:'-u'|'-g'){
  const n=execFileSync('/usr/bin/id',[flag,name],{encoding:'utf8',timeout:2000,env:{PATH:'/usr/bin:/bin',LANG:'C'}}).trim();
  if(!/^[1-9][0-9]*$/.test(n)||Number(n)>=4294967295)throw deny();return Number(n);
}
function openJournal(){
  const path=STATE+'/provision.sqlite';
  // The installer creates the DB explicitly. Never silently recreate a lost
  // journal, which would discard the permanent one-use history.
  for(const suffix of ['','-journal','-wal','-shm']){
    try{
      const s=lstatSync(path+suffix);
      if(!s.isFile()||s.uid!==0||s.gid!==0||s.nlink!==1||(s.mode&0o7777)!==0o600||suffix==='-wal'||suffix==='-shm')throw deny();
    }catch(e){if(!suffix||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  const db=new DatabaseSync(path,{allowExtension:false});
  try{db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;');
    if(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw deny();
    return db;
  }catch(e){db.close();throw e;}
}
async function main(){
  if(process.getuid?.()!==0||process.cwd()!==ROOT||process.env.MAIL_COMMERCIAL_JOB_OPERATOR!=='1'||
    process.env.MAIL_COMMERCIAL_PERMANENT_PROVISIONER!=='1'||process.env.MAIL_COMMERCIAL_LOCK_HELD!=='1')throw deny();
  const action=process.argv[2];if(process.argv.length!==3||!['provision','recover'].includes(action))throw deny();
  process.umask(0o077);
  dir(STATE,0,0,0o700);dir(RUN,0,0,0o755);
  const ownerUid=identity('mail-manager-owner','-u'),ownerGid=identity('mail-manager-owner','-g'),storageUid=identity('mail-pdf-storage','-u');
  dir(RUN+'/owner',ownerUid,ownerGid,0o700);
  const platform=createPermanentSystemdPlatform(),db=openJournal(),key=read(STATE+'/destination.key',32);
  try{
    if(key.length!==32)throw deny();
    const journal=new CommercialPdfProvisionJournal(db),lifecycle=new PermanentCommercialPdfLifecycle(journal,platform);
    const boundary:PrivatePdfProvisionBoundary={
      // The fixed Python root entrypoint holds the cross-process lock for the
      // complete child lifetime, including expiry/reconciliation.
      async exclusive(fn){return await fn();},
      async loadInputs(reviewId){
        const id=hex.parse(reviewId);
        return {
          policy:json(read(RUN+'/capture-policy.json',4096)),
          capture:json(read(RUN+'/owner/'+id+'.capture.json',4096,ownerUid,ownerGid)),
          hosts:json(read(STATE+'/allowed-hosts.json',16384)),
          snapshot:json(read(RUN+'/destination-snapshot.json',16384))
        };
      },
      async assertPreparedDraft(id,digest){
        // Existing separate owner draft reader checks ledger status, integrity
        // and suppression. This root process does not open the mail ledger.
        const s=lstatSync('/run/mail-owner-draft.sock');
        if(!s.isSocket()||s.uid!==0||s.gid!==ownerGid||(s.mode&0o7777)!==0o660)throw deny();
        const d=await createOwnerDraftClient()(id);
        if(d.id!==id||d.digest!==digest)throw deny();
      }
    };
    const provisioner=new PrivatePdfProvisioner(db,journal,lifecycle,boundary,key,ownerUid,storageUid);
    try{
      if(action==='recover'){
        if(bounded(0,1).length)throw deny();
        // Only a trusted root maintenance/expiry entrypoint may call recovery.
        const r=await provisioner.recover();process.stdout.write(JSON.stringify(r));return;
      }
      const raw=input.parse(json(bounded(0,4096)));
      const r=await provisioner.provision({reviewId:raw.reviewId},raw.envelope);
      process.stdout.write(JSON.stringify(r));
    }finally{provisioner.close();}
  }finally{key.fill(0);db.close();}
}
try{await main();}catch{console.error('COMMERCIAL_PDF_PERMANENT_RECONCILIATION_REQUIRED');process.exitCode=1;}
