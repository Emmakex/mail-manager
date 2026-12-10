// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Permanent private root-side entrypoint. Inert until a separately reviewed
// installation supplies the fixed protected directories, socket and root lock.
// No public HTTP/MCP endpoint, SMTP, shell commands or caller-controlled paths.
import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync,writeFileSync,fsyncSync,renameSync,unlinkSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {Resolver} from 'node:dns/promises';
import {commercialDestinationHost,planCommercialDestination} from '../src/commercial-pdf-destination-review.ts';
import {parseCommercialPdfCapturePolicy} from '../src/commercial-pdf-captured-flow.ts';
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
const previewInput=z.strictObject({reviewId:hex});
const closeInput=z.strictObject({reviewId:hex,close:z.literal(true)});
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
function publishSnapshot(snapshot:unknown){
  const target=RUN+'/destination-snapshot.json';
  try{const s=lstatSync(target);if(!s.isFile()||s.uid!==0||s.gid!==0||s.nlink!==1||(s.mode&0o7777)!==0o600)throw deny();}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const temp=RUN+'/.destination-'+randomBytes(16).toString('hex')+'.tmp';
  let created=false;
  try{
    const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);created=true;
    try{writeFileSync(fd,JSON.stringify(snapshot));fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(temp,target);created=false;
    const d=openSync(RUN,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{fsyncSync(d);}finally{closeSync(d);}
  }finally{if(created)unlinkSync(temp);}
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
  const action=process.argv[2];if(process.argv.length!==3||!['preview','provision','close','recover'].includes(action))throw deny();
  process.umask(0o077);
  dir(STATE,0,0,0o700);dir(RUN,0,0,0o755);
  const ownerUid=identity('mail-manager-owner','-u'),ownerGid=identity('mail-manager-owner','-g'),storageUid=identity('mail-pdf-storage','-u');
  dir(RUN+'/owner',ownerUid,ownerGid,0o700);
  const dynamic=process.env.MAIL_COMMERCIAL_DYNAMIC_POLICY??'0';
  if(!['0','1'].includes(dynamic))throw deny();
  const loadPolicy=(rawId:string)=>{
    const id=hex.parse(rawId);
    // In reusable mode the independently authenticated owner service supplies
    // redacted metadata only. Root still validates the authoritative draft,
    // its configured host allowlist, DNS and exact signed owner decision.
    const raw=dynamic==='1'?json(read(RUN+'/owner/'+id+'.policy.json',4096,ownerUid,ownerGid)):
      json(read(RUN+'/capture-policy.json',4096));
    const p=parseCommercialPdfCapturePolicy(raw,Date.now());
    if(p.binding.reviewId!==id)throw deny();
    return p;
  };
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
          policy:loadPolicy(id),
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
    if(action==='preview'){
      const {reviewId}=previewInput.parse(json(bounded(0,4096)));
      if(journal.active()||db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pdf_destination_consumed'").get()&&
         db.prepare('SELECT 1 FROM pdf_destination_consumed WHERE review_id=?').get(reviewId))throw deny();
      const policy=loadPolicy(reviewId);
      const capture=json(read(RUN+'/owner/'+reviewId+'.capture.json',4096,ownerUid,ownerGid));
      const hosts=json(read(STATE+'/allowed-hosts.json',16384));
      const p=parseCommercialPdfCapturePolicy(policy,Date.now());
      if(p.binding.reviewId!==reviewId)throw deny();
      const host=commercialDestinationHost(policy,capture,hosts,Date.now());
      await boundary.assertPreparedDraft(p.binding.draftId,p.binding.draftDigest);
      const resolver=new Resolver({timeout:2000,tries:1});
      let addresses:string[];
      try{addresses=[...new Set(await resolver.resolve4(host))];}finally{resolver.cancel();}
      const snapshot={host,addresses,resolvedAt:Date.now()};
      const plan=planCommercialDestination(policy,capture,hosts,snapshot,Date.now());
      publishSnapshot(snapshot);
      process.stdout.write(JSON.stringify({reviewId,snapshot,address:plan.addresses[0],expiresAt:plan.expiresAt}));
      return;
    }
    const provisioner=new PrivatePdfProvisioner(db,journal,lifecycle,boundary,key,ownerUid,storageUid);
    try{
      if(action==='close'){
        // Exact authenticated owner-peer cleanup only, never activation.
        const {reviewId}=closeInput.parse(json(bounded(0,4096)));
        const active=journal.active();
        if(!active||active.reviewId!==reviewId)throw deny();
        const receipt=await provisioner.recover();
        if(!receipt||receipt.reviewId!==reviewId||receipt.state!=='closed')throw deny();
        process.stdout.write(JSON.stringify({reviewId,closed:true,outcome:receipt.outcome,
          approvalCreated:false,sent:false}));return;
      }
      if(action==='recover'){
        if(bounded(0,1).length)throw deny();
        // Only a trusted root maintenance/expiry entrypoint may call recovery.
        const active=journal.active();
        // Periodic maintenance must never interrupt a still-valid owner job.
        if(!active||active.expiresAt>Date.now()){process.stdout.write('null');return;}
        const r=await provisioner.recover();process.stdout.write(JSON.stringify(r));return;
      }
      const raw=input.parse(json(bounded(0,4096)));
      const r=await provisioner.provision({reviewId:raw.reviewId},raw.envelope);
      process.stdout.write(JSON.stringify(r));
    }finally{provisioner.close();}
  }finally{key.fill(0);db.close();}
}
try{await main();}catch{console.error('COMMERCIAL_PDF_PERMANENT_RECONCILIATION_REQUIRED');process.exitCode=1;}
