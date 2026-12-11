// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Root-only, explicit pilot adapter. No MCP, HTTP or automatic installation.
// Invoke only under the fixed operator lock; no arbitrary commands/paths.
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import type {PermanentCommercialPdfPlatform} from '../src/commercial-pdf-permanent-lifecycle.ts';
import {parseCommercialStoragePermit} from '../src/commercial-pdf-storage-permit.ts';
import {COMMERCIAL_PDF_STAGE,readStagedCommercialPdf} from '../src/commercial-pdf-stage.ts';
import {constants,openSync,closeSync,readSync,writeFileSync,fstatSync,fsyncSync,lstatSync,mkdirSync,unlinkSync,rmdirSync,renameSync,readdirSync} from 'node:fs';
import {assertCommercialJobUnitsIdle,classifyUnitFileListing,parseSystemdUnitPaths} from '../src/commercial-pdf-systemd-preflight.ts';
import {CommercialJobLifecycle,type CommercialJobPlatform,type WorkerJob} from '../src/commercial-pdf-job-lifecycle.ts';
import {renderCommercialPdfWorkerJob} from '../src/commercial-pdf-worker-job.ts';
import {parseCommercialPdfCapturePolicy,commercialPdfCaptureReceipt} from '../src/commercial-pdf-captured-flow.ts';
import {validateCommercialPdfReady} from '../src/commercial-pdf-private-handoff.ts';
import {syntheticCommercialDraft} from '../src/commercial-pdf-synthetic-draft.ts';
import {Resolver} from 'node:dns/promises';
import {commercialDestinationHost,planCommercialDestination,issueReviewedCommercialPermit} from '../src/commercial-pdf-destination-review.ts';
import * as z from 'zod/v4';
const R='/run/mail-pdf-storage',J=R+'/jobs',U='/run/systemd/system',RT='/opt/mail-manager-pdf-storage/current';
const SLICE='mailpdfjob.slice',TIMER='mail-commercial-pdf-job-expiry',SOCKET='mail-commercial-pdf-storage.socket',SERVICE='mail-commercial-pdf-storage@.service';
const INSTANCE='mail-commercial-pdf-storage@job.service',GATE=R+'/worker-gate.json',DRAFT_BINDING=R+'/draft-binding.json';
const deny=()=>Error('Commercial PDF systemd operation unavailable; reconcile.');
const env={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C',SYSTEMD_PAGER:'cat',SYSTEMD_COLORS:'0'};
const socketTemplate="# Disabled candidate: do not install/start until separately approved.\n[Socket]\nListenStream=/run/mail-pdf-storage/worker.sock\nAccept=no\nService=mail-commercial-pdf-storage@job.service\nSocketUser=root\nSocketGroup=mail-manager-owner\nSocketMode=0660\nRemoveOnStop=yes\nBacklog=1\nTriggerLimitIntervalSec=15min\nTriggerLimitBurst=1\n";
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema=z.strictObject({hosts:z.array(z.string()),snapshot:z.unknown(),selection:z.unknown()});
const markerSchema=z.strictObject({reviewId:hex,permit:z.unknown(),ownerUid:z.number().int().positive(),storageUid:z.number().int().positive()});
function run(bin:string,args:string[]){return execFileSync(bin,args,{encoding:'utf8',env,timeout:20000,maxBuffer:262144,stdio:['ignore','pipe','pipe']}).trim();}
function ctl(...args:string[]){return run('/usr/bin/systemctl',args);}
function unitFiles(unit:string){
  const r=spawnSync('/usr/bin/systemctl',['list-unit-files','--no-legend','--no-pager',unit],{encoding:'utf8',env,timeout:20000,maxBuffer:262144,stdio:['ignore','pipe','pipe']});
  return classifyUnitFileListing(r);
}
function show(unit:string,property:string){return ctl('show',unit,'-p',property,'--value');}
function absent(path:string){try{lstatSync(path);return false;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return true;throw e;}}
function directory(path:string,mode:number,gid=0){const s=lstatSync(path);if(!s.isDirectory()||s.uid!==0||s.gid!==gid||(s.mode&0o7777)!==mode)throw deny();}
function syncDir(path:string){const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}}
function read(path:string,max:number,uid=0,gid=0,mode=0o600){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const bytes=Buffer.alloc(max+1);
  try{
    const before=fstatSync(fd);
    if(!before.isFile()||before.uid!==uid||before.gid!==gid||before.nlink!==1||(before.mode&0o7777)!==mode||before.size<1||before.size>max)throw deny();
    let n=0;while(n<=max){const k=readSync(fd,bytes,n,max+1-n,null);if(!k)break;n+=k;if(n>max)throw deny();}
    const after=fstatSync(fd);
    if(n!==before.size||after.size!==before.size||before.ctimeMs!==after.ctimeMs||before.mtimeMs!==after.mtimeMs||after.nlink!==1)throw deny();
    return Buffer.from(bytes.subarray(0,n));
  }finally{bytes.fill(0);closeSync(fd);}
}
function json(path:string,max=4096,uid=0,gid=0,mode=0o600){const b=read(path,max,uid,gid,mode);try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}finally{b.fill(0);}}
function create(path:string,data:Buffer|string,mode=0o600,gid=0){
  const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,mode);
  try{fs.fchownSync(fd,0,gid);fs.fchmodSync(fd,mode);writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}
}
import * as fs from 'node:fs';
function exactFile(path:string,expected:string){const bytes=read(path,32768,0,0,0o644);try{if(bytes.toString('utf8')!==expected)throw deny();}finally{bytes.fill(0);}}
function identities(){
  const num=(name:string,flag:string)=>{const s=run('/usr/bin/id',[flag,name]);if(!/^[1-9][0-9]*$/.test(s)||Number(s)>=4294967295)throw deny();return Number(s);};
  const ownerUid=num('mail-manager-owner','-u'),ownerGid=num('mail-manager-owner','-g'),storageUid=num('mail-pdf-storage','-u'),storageGid=num('mail-pdf-storage','-g');
  if(ownerUid===storageUid)throw deny();return {ownerUid,ownerGid,storageUid,storageGid};
}
function draftReaderGid(){
  const raw=run('/usr/bin/id',['-g','mail-manager']);
  if(!/^[1-9][0-9]*$/.test(raw)||Number(raw)>=4294967295)throw deny();
  return Number(raw);
}
function draftBinding(job:WorkerJob){
  const permit=parseCommercialStoragePermit(JSON.parse(job.permitJson),job.expiresAt-1);
  return {draftId:permit.binding.draftId,draftDigest:permit.binding.draftDigest,expiresAt:job.expiresAt};
}
function rootBase(){
  if(process.getuid?.()!==0||process.cwd()!==RT||process.env.MAIL_COMMERCIAL_JOB_OPERATOR!=='1')throw deny();
  for(const path of ['/opt/mail-manager-pdf-storage',RT,RT+'/ops',RT+'/src'])directory(path,0o755);
  directory(R,0o755);directory(J,0o755);directory(J+'/claims',0o700);
  directory(U,0o755);
}
function instances(){
  const out=ctl('list-units','--all','--plain','--no-legend','--no-pager','mail-commercial-pdf-storage@*.service');
  if(!out)return [];
  return out.split('\n').map(line=>{const name=line.trim().split(/\s+/)[0];if(!/^mail-commercial-pdf-storage@[A-Za-z0-9_.:\\x-]+\.service$/.test(name))throw deny();return name;});
}
function sliceText(job:WorkerJob){return '[Slice]\nIPAddressDeny=any\nIPAddressAllow='+job.networkAddress+'\n';}
function serviceText(job:WorkerJob){
  if(job.candidateUnit.split('Environment=MAIL_COMMERCIAL_STORAGE_ENABLED=0').length!==2)throw deny();
  const replace=(s:string,old:string,value:string)=>{if(s.split(old).length!==2)throw deny();return s.replace(old,value);};
  let unit=replace(job.candidateUnit,'Environment=MAIL_COMMERCIAL_STORAGE_ENABLED=0','Environment=MAIL_COMMERCIAL_STORAGE_ENABLED=1');
  unit=replace(unit,'[Service]\n','[Service]\nSlice='+SLICE+'\nSockets='+SOCKET+'\nRestart=no\n');
  unit=replace(unit,'commercial-pdf-storage-broker.py','commercial-pdf-storage-leaf.py');
  unit=replace(unit,'StandardInput=socket','StandardInput=null');
  // The unprivileged listener waits for owner consent. The existing broker
  // still limits one dispatch to 16s and the child enforces the permit expiry.
  return replace(unit,'RuntimeMaxSec=20s','RuntimeMaxSec=900s');
}
function pin(job:WorkerJob){
  console.error('COMMERCIAL_JOB_CHECK_PIN_FILES');
  exactFile(U+'/'+SLICE,sliceText(job));exactFile(U+'/'+SERVICE,serviceText(job));exactFile(U+'/'+SOCKET,socketTemplate);
  console.error('COMMERCIAL_JOB_CHECK_SLICE_PROPERTIES');
  if(show(SLICE,'ActiveState')!=='active'||show(SLICE,'ControlGroup')!=='/'+SLICE||
     show(SLICE,'IPAddressAllow')!==job.networkAddress)throw deny();
  const blocked=show(SLICE,'IPAddressDeny').split(/\s+/).sort().join(' ');
  if(blocked!=='0.0.0.0/0 ::/0'&&blocked!=='any')throw deny();
  if(!lstatSync('/sys/fs/cgroup/'+SLICE).isDirectory())throw deny();
}
function leafIdentity(job:WorkerJob){
  const pid=show(INSTANCE,'MainPID'),invocation=show(INSTANCE,'InvocationID');
  const path='/'+SLICE+'/'+INSTANCE;
  if(!/^[1-9][0-9]*$/.test(pid)||!/^[a-f0-9]{32}$/.test(invocation)||
     show(INSTANCE,'ActiveState')!=='active'||show(INSTANCE,'ControlGroup')!==path||
     show(INSTANCE,'Slice')!==SLICE||show(INSTANCE,'User')!=='mail-pdf-storage'||
     show(INSTANCE,'Group')!=='mail-pdf-storage'||show(INSTANCE,'FragmentPath')!==U+'/'+SERVICE||
     show(INSTANCE,'DropInPaths')!==''||show(INSTANCE,'IPAddressAllow')!==job.networkAddress||
     show(INSTANCE,'NoNewPrivileges')!=='yes'||show(INSTANCE,'CapabilityBoundingSet')!=='')throw deny();
  const blocked=show(INSTANCE,'IPAddressDeny').split(/\s+/).sort().join(' ');
  if(blocked!=='0.0.0.0/0 ::/0'&&blocked!=='any')throw deny();
  if(fs.readFileSync('/proc/'+pid+'/cgroup','utf8').trim()!=='0::'+path)throw deny();
  const status=fs.readFileSync('/proc/'+pid+'/status','utf8');
  const uid=status.match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m);
  if(!uid||uid.slice(1).some(x=>Number(x)!==job.storageUid))throw deny();
  return {pid:Number(pid),invocation};
}
function verifyLeaf(job:WorkerJob){
  console.error('COMMERCIAL_JOB_CHECK_BPF_LEAF');
  const before=leafIdentity(job);
  const output=run('/usr/bin/python3',['-I','-B',RT+'/ops/commercial-pdf-bpf-query.py','--job']);
  if(output!=='COMMERCIAL_BPF_DIRECT_AND_EFFECTIVE_OK'||JSON.stringify(before)!==JSON.stringify(leafIdentity(job)))throw deny();
  console.error(output);
  return before;
}
function removeRegular(path:string,mode:number,gid=0){
  if(absent(path))return;
  const s=lstatSync(path);if(!s.isFile()||s.uid!==0||s.gid!==gid||s.nlink!==1||(s.mode&0o7777)!==mode)throw deny();unlinkSync(path);
}
function stop(unit:string){if(show(unit,'LoadState')!=='not-found')ctl('stop',unit);}
function active(job:WorkerJob){
  const m=markerSchema.parse(json(J+'/active.json'));
  if(m.reviewId!==job.reviewId||m.ownerUid!==job.ownerUid||m.storageUid!==job.storageUid||JSON.stringify(m.permit)!==JSON.stringify(JSON.parse(job.permitJson)))throw deny();
}
class Platform implements CommercialJobPlatform{
  readonly #ownerGid:number;
  constructor(gid:number){this.#ownerGid=gid;}
  async assertIdle(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_ASSERT_IDLE');
    rootBase();
    assertCommercialJobUnitsIdle({
      unitFiles,
      property:show,
      exists:path=>!absent(path),
      unitPaths:()=>parseSystemdUnitPaths(run('/usr/bin/systemd-analyze',['unit-paths'])),
      stage:code=>console.error('COMMERCIAL_JOB_PREFLIGHT_'+code)
    });
    if(instances().length||![J+'/active.json',J+'/claims/'+job.reviewId,job.directory,R+'/worker.sock',GATE,GATE+'.tmp',DRAFT_BINDING,U+'/'+SOCKET,U+'/'+SERVICE,U+'/'+SLICE].every(absent))throw deny();
    const id=identities();if(id.ownerUid!==job.ownerUid||id.storageUid!==job.storageUid||id.ownerGid!==this.#ownerGid)throw deny();
    // Require a functioning separate draft socket before network activation.
    const ds=lstatSync(R+'/draft.sock');if(!ds.isSocket()||ds.uid!==0||(ds.mode&0o7777)!==0o660)throw deny();
    if(process.env.MAIL_COMMERCIAL_DYNAMIC_POLICY==='1'){
      if(ds.gid!==id.storageGid||show('mail-commercial-pdf-draft.socket','ActiveState')!=='active'||
        show('mail-commercial-pdf-draft.socket','Triggers')!=='mail-commercial-pdf-draft.service'||
        !show('mail-commercial-pdf-draft.service','Environment').split(/\s+/).includes('MAIL_COMMERCIAL_DRAFT_DYNAMIC=1'))throw deny();
    }
  }
  async claim(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_CLAIM');
    create(J+'/claims/'+job.reviewId,'consumed\n');syncDir(J+'/claims');
    create(J+'/active.json',JSON.stringify({reviewId:job.reviewId,permit:JSON.parse(job.permitJson),ownerUid:job.ownerUid,storageUid:job.storageUid}));syncDir(J);
  }
  async armExpiry(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_ARM_EXPIRY');
    active(job);
    const ms=job.expiresAt-Date.now();if(ms<=0||ms>900000)throw deny();
    run('/usr/bin/systemd-run',['--collect','--unit='+TIMER,'--on-active='+ms+'ms','--timer-property=AccuracySec=1s','--property=WorkingDirectory='+RT,'--property=UMask=0077','--property=TimeoutStartSec=90s','--setenv=MAIL_COMMERCIAL_JOB_OPERATOR=1','/usr/bin/python3','-I','-B',RT+'/ops/commercial-pdf-job-operator.py','expire',job.reviewId]);
    if(show(TIMER+'.timer','ActiveState')!=='active')throw deny();
  }
  async stage(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_STAGE');
    active(job);mkdirSync(job.directory,{mode:0o750});fs.chownSync(job.directory,0,this.#ownerGid);fs.chmodSync(job.directory,0o750);
    create(job.permitPath,job.permitJson);
    if(process.env.MAIL_COMMERCIAL_DYNAMIC_POLICY==='1'){
      // Exact real-draft binding, readable only by the separate ledger
      // reader. The storage UID can only query its dedicated Unix socket.
      create(DRAFT_BINDING,JSON.stringify(draftBinding(job)),0o640,draftReaderGid());syncDir(R);
    }
    const key=read(process.env.MAIL_COMMERCIAL_DYNAMIC_POLICY==='1'?'/var/lib/mail-manager-pdf-provisioner/worker.key':R+'/worker.key',32);try{if(key.length!==32)throw deny();create(job.keyPath,key);}finally{key.fill(0);}
    create(U+'/'+SERVICE,serviceText(job),0o644);create(U+'/'+SOCKET,socketTemplate,0o644);create(U+'/'+SLICE,sliceText(job),0o644);
    syncDir(job.directory);syncDir(U);
    console.error('COMMERCIAL_JOB_CHECK_UNIT_VERIFY');
    run('/usr/bin/systemd-analyze',['verify',U+'/'+SERVICE,U+'/'+SOCKET,U+'/'+SLICE]);
    ctl('daemon-reload');ctl('start',SLICE);pin(job);
  }
  async startSocket(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_START_SOCKET');active(job);pin(job);ctl('start',SOCKET);ctl('start',INSTANCE);}
  async verifySocketAndIsolation(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_VERIFY_SOCKET_AND_ISOLATION');
    active(job);pin(job);
    if(show(SOCKET,'ActiveState')!=='active'||show(SOCKET,'Accept')!=='no'||show(SOCKET,'Triggers')!==INSTANCE)throw deny();
    verifyLeaf(job);
    const s=lstatSync(R+'/worker.sock');if(!s.isSocket()||s.uid!==0||s.gid!==this.#ownerGid||(s.mode&0o7777)!==0o660)throw deny();
  }
  async publishReady(job:WorkerJob,ready:string){console.error('COMMERCIAL_JOB_STAGE_PUBLISH_READY');
    active(job);await this.verifySocketAndIsolation(job);
    if(Date.now()>=job.expiresAt)throw deny();
    const path=job.directory+'/ready.json';if(!absent(path)||!absent(GATE)||!absent(GATE+'.tmp'))throw deny();
    const identity=verifyLeaf(job),gid=identities().storageGid;
    create(GATE+'.tmp',JSON.stringify({...identity,reviewId:job.reviewId,expiresAt:job.expiresAt,permitSha256:createHash('sha256').update(job.permitJson).digest('hex')}),0o640,gid);renameSync(GATE+'.tmp',GATE);syncDir(R);
    if(Date.now()>=job.expiresAt)throw deny();
    create(path+'.tmp',ready,0o640,this.#ownerGid);renameSync(path+'.tmp',path);syncDir(job.directory);
  }
  async stopSocket(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_STOP_SOCKET');active(job);stop(SOCKET);}
  async retractReady(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_RETRACT_READY');active(job);for(const path of [GATE,GATE+'.tmp'])removeRegular(path,0o640,identities().storageGid);for(const n of ['ready.json','ready.json.tmp'])removeRegular(job.directory+'/'+n,0o640,this.#ownerGid);}
  async stopInstances(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_STOP_INSTANCES');active(job);for(const unit of instances())stop(unit);stop(SLICE);}
  async assertQuiescent(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_ASSERT_QUIESCENT');
    active(job);
    for(const unit of [SOCKET,SLICE,...instances()])if(!['inactive','failed'].includes(show(unit,'ActiveState')))throw deny();
    if(!absent(R+'/worker.sock')||!absent(GATE)||!absent(GATE+'.tmp'))throw deny();
  }
  async removeCredentialsAndUnit(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_REMOVE_CREDENTIALS_AND_UNIT');
    active(job);await this.assertQuiescent(job);
    if(!absent(DRAFT_BINDING)){
      const gid=draftReaderGid(),binding=json(DRAFT_BINDING,1024,0,gid,0o640);
      if(JSON.stringify(binding)!==JSON.stringify(draftBinding(job)))throw deny();
      removeRegular(DRAFT_BINDING,0o640,gid);syncDir(R);
    }
    for(const [name,expected] of [[SERVICE,serviceText(job)],[SOCKET,socketTemplate],[SLICE,sliceText(job)]])if(!absent(U+'/'+name)){exactFile(U+'/'+name,expected);unlinkSync(U+'/'+name);}
    if(!absent(job.directory)){
      directory(job.directory,0o750,this.#ownerGid);
      removeRegular(job.keyPath,0o600);removeRegular(job.permitPath,0o600);
      if(readdirSync(job.directory).length)throw deny();rmdirSync(job.directory);
    }
    ctl('daemon-reload');syncDir(U);syncDir(J);
  }
  async disarmExpiry(job:WorkerJob){console.error('COMMERCIAL_JOB_STAGE_DISARM_EXPIRY');active(job);stop(TIMER+'.timer');removeRegular(J+'/active.json',0o600);syncDir(J);}
}
async function cleanup(reviewId:string,quiet=false){
  const m=markerSchema.parse(json(J+'/active.json'));
  if(m.reviewId!==reviewId)throw deny();
  // Validate historical permit at a time just before its deadline; never
  // use the reconstructed job to activate. Expired cleanup is required.
  const expires=z.object({expiresAt:z.number().int().positive()}).parse(m.permit).expiresAt;
  const job=renderCommercialPdfWorkerJob(m.permit,m.ownerUid,m.storageUid,expires-1);
  const ids=identities();if(ids.ownerUid!==job.ownerUid||ids.storageUid!==job.storageUid)throw deny();
  const p=new Platform(ids.ownerGid);
  let failed=false;
  for(const fn of [()=>p.stopSocket(job),()=>p.retractReady(job),()=>p.stopInstances(job),()=>p.assertQuiescent(job)])try{await fn();}catch{failed=true;}
  if(failed)throw deny();
  await p.removeCredentialsAndUnit(job);await p.disarmExpiry(job);
  if(quiet)console.error('COMMERCIAL_JOB_CLEANUP_OK');else console.log('COMMERCIAL_JOB_CLEANUP_OK');
}
// The same certified OS adapter is used by the separately installed permanent
// provisioner. No browser/MCP call can construct it; the private entrypoint
// must hold the existing root flock during all operations. The independent
// expiry timer still runs the original fixed close-only operator.
export function createPermanentSystemdPlatform():PermanentCommercialPdfPlatform{
  rootBase();
  if(process.env.MAIL_COMMERCIAL_PERMANENT_PROVISIONER!=='1')throw deny();
  const assertNoPilot=()=>{
    for(const u of ['mail-commercial-capture-pilot-rollback.timer','mail-commercial-capture-pilot-rollback.service',
      'mail-commercial-pdf-pilot-rollback.timer','mail-commercial-pdf-pilot-rollback.service']){
      if(show(u,'LoadState')!=='not-found')throw deny();
    }
    for(const u of ['mail-manager-oauth-gateway.service','mail-owner-web.service']){
      for(const path of ['/run/systemd/system','/etc/systemd/system']){
        if(!absent(path+'/'+u+'.d/zz-commercial-capture-pilot.conf')||
           !absent(path+'/'+u+'.d/zz-commercial-pdf-pilot.conf'))throw deny();
      }
    }
  };
  assertNoPilot();
  const ids=identities(),p=new Platform(ids.ownerGid);
  const checkJob=(job:WorkerJob)=>{
    rootBase();assertNoPilot();
    const current=identities();
    if(current.ownerUid!==job.ownerUid||current.storageUid!==job.storageUid||
       current.ownerGid!==ids.ownerGid||current.storageGid!==ids.storageGid)throw deny();
  };
  return {
    async assertIdle(job){checkJob(job);await p.assertIdle(job);},
    claim:job=>p.claim(job),
    armExpiry:job=>p.armExpiry(job),
    stage:job=>p.stage(job),
    startSocket:job=>p.startSocket(job),
    verifySocketAndIsolation:job=>p.verifySocketAndIsolation(job),
    publishReady:(job,ready)=>p.publishReady(job,ready),
    stopSocket:job=>p.stopSocket(job),
    retractReady:job=>p.retractReady(job),
    stopInstances:job=>p.stopInstances(job),
    assertQuiescent:job=>p.assertQuiescent(job),
    removeCredentialsAndUnit:job=>p.removeCredentialsAndUnit(job),
    disarmExpiry:job=>p.disarmExpiry(job),
    async reconcileClosedJob(job){
      checkJob(job);
      // If the marker exists, only the matching exact job can be cleaned.
      // If expiry already removed it (or a reboot cleared /run), prove
      // complete absence below; never synthesize ownership to remove files.
      if(!absent(J+'/active.json')){active(job);await cleanup(job.reviewId,true);}
      const paths=[J+'/active.json',job.directory,R+'/worker.sock',GATE,GATE+'.tmp',DRAFT_BINDING,
        U+'/'+SOCKET,U+'/'+SERVICE,U+'/'+SLICE];
      if(!paths.every(absent)||instances().length)throw deny();
      assertCommercialJobUnitsIdle({
        unitFiles,property:show,exists:path=>!absent(path),
        unitPaths:()=>parseSystemdUnitPaths(run('/usr/bin/systemd-analyze',['unit-paths']))
      });
      // A stage is evidence only while independently readable and verified.
      // Absence, expiry, an invalid file or lost receipt is never evidence
      // that the download did not occur. No retry and no new attachment read
      // after its deadline. Returned bytes are zeroed immediately.
      const permit=parseCommercialStoragePermit(JSON.parse(job.permitJson),job.expiresAt-1);
      const b=permit.binding,now=Date.now();
      if(now>=b.expiresAt)return 'uncertain';
      try{
        const result=readStagedCommercialPdf(COMMERCIAL_PDF_STAGE,job.storageUid,b,
          {id:b.draftId,digest:b.draftDigest},now);
        result.bytes.fill(0);
        return 'stored';
      }catch{return 'uncertain';}
    }
  };
}

async function reviewDestination(policy:unknown,capture:unknown,host:string){
  const hosts=[host],target=commercialDestinationHost(policy,capture,hosts,Date.now());
  const resolver=new Resolver({timeout:2000,tries:1});
  let addresses:string[];
  try{addresses=[...new Set(await resolver.resolve4(target))];}finally{resolver.cancel();}
  const snapshot={host:target,addresses,resolvedAt:Date.now()};
  const plan=planCommercialDestination(policy,capture,hosts,snapshot,Date.now());
  const fd=openSync('/dev/tty',constants.O_RDWR|constants.O_NOCTTY);
  const ask=(prompt:string)=>{
    writeFileSync(fd,prompt);
    const line:number[]=[];const b=Buffer.alloc(1);
    while(line.length<256){if(readSync(fd,b,0,1,null)!==1)throw deny();if(b[0]===10)return Buffer.from(line).toString('utf8').trim();line.push(b[0]);}
    throw deny();
  };
  try{
    const address=ask('Exact destination: '+target+'\nReview: '+plan.binding.reviewId+'\nSHA-256: '+plan.binding.attachment.sha256+'\nDNS: '+plan.addresses.join(', ')+'\nSelect one IPv4: ');
    if(!plan.addresses.includes(address))throw deny();
    const confirmation=ask('Type AUTHORIZE EXACT PDF DESTINATION to provision worker: ');
    if(confirmation!=='AUTHORIZE EXACT PDF DESTINATION')throw deny();
    return {hosts,snapshot,selection:{purpose:'commercial-pdf-destination-selection-v1',planDigest:plan.planDigest,address,expiresAt:parseCommercialPdfCapturePolicy(policy,Date.now()).expiresAt}};
  }finally{closeSync(fd);}
}
async function main(){
  rootBase();
  const [action,id]=process.argv.slice(2);
  if(process.argv.length===4&&(action==='expire'||action==='close')){await cleanup(hex.parse(id));return;}
  if(!(process.argv.length===3&&action==='activate')&&!(process.argv.length===4&&action==='review'))throw deny();
  if(show('mail-commercial-capture-pilot-rollback.timer','ActiveState')!=='active')throw deny();
  const ids=identities(),now=Date.now();
  const policy=parseCommercialPdfCapturePolicy(json(R+'/capture-policy.json'),now);
  const fixture=syntheticCommercialDraft();if(policy.binding.draftId!==fixture.id||policy.binding.draftDigest!==fixture.digest)throw deny();
  const owner=lstatSync(R+'/owner');if(!owner.isDirectory()||owner.uid!==ids.ownerUid||owner.gid!==ids.ownerGid||(owner.mode&0o7777)!==0o700)throw deny();
  const capture=commercialPdfCaptureReceipt.parse(json(R+'/owner/'+policy.binding.reviewId+'.capture.json',4096,ids.ownerUid,ids.ownerGid));
  // Root-only operator decision file. Its contents must come from an
  // independently reviewed fresh DNS snapshot, not an MCP/browser request.
  const input=action==='review'?await reviewDestination(policy,capture,id):inputSchema.parse(json(R+'/destination-decision.json',16384));
  console.error('COMMERCIAL_JOB_STAGE_VALIDATE_REVIEW');
  const permit=issueReviewedCommercialPermit(policy,capture,input.hosts,input.snapshot,input.selection,Date.now());
  validateCommercialPdfReady({purpose:'commercial-pdf-worker-ready-v1',permit,ownerUid:ids.ownerUid,storageUid:ids.storageUid},policy,capture,ids.ownerUid,ids.storageUid,now);
  const lifecycle=new CommercialJobLifecycle(new Platform(ids.ownerGid));
  const ready=await lifecycle.activate(permit,ids.ownerUid,ids.storageUid);
  console.log(JSON.stringify({...ready,workerReady:true,attachmentStored:false,approvalCreated:false,sent:false}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await main();}catch{console.error('COMMERCIAL_JOB_OPERATOR_RECONCILIATION_REQUIRED');process.exitCode=1;}
}
