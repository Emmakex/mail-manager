// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only service, separate from the owner and gateway sockets.
import {constants,openSync,fstatSync,lstatSync,readSync,closeSync} from 'node:fs';
import {makeOwnerDraftServer,localOwnerDraftReader} from '../src/owner-draft-reader.ts';
import {syntheticCommercialReader,syntheticCommercialDraft} from '../src/commercial-pdf-synthetic-draft.ts';
import {restrictStorageDraftReader} from '../src/commercial-pdf-draft-reader.ts';
function dynamicPermit(){
  const parent=lstatSync('/run/mail-pdf-storage');
  if(!parent.isDirectory()||parent.uid!==0||parent.gid!==0||(parent.mode&0o7777)!==0o755)throw Error('Unsafe binding directory');
  const fd=openSync('/run/mail-pdf-storage/draft-binding.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK),buf=Buffer.alloc(1025);
  try{
    const before=fstatSync(fd);
    if(!before.isFile()||before.uid!==0||before.gid!==process.getgid?.()||before.nlink!==1||
      (before.mode&0o7777)!==0o640||before.size<1||before.size>1024)throw Error('Invalid binding');
    let n=0;while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
    const after=fstatSync(fd);
    if(n!==before.size||after.size!==before.size||after.ctimeMs!==before.ctimeMs||after.mtimeMs!==before.mtimeMs||after.nlink!==1)throw Error('Changed binding');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n)));
  }finally{buf.fill(0);closeSync(fd);}
}
function permit(){
  const dir=process.env.CREDENTIALS_DIRECTORY;
  if(dir!=='/run/credentials/mail-commercial-pdf-draft.service')throw Error('Credential required');
  const fd=openSync(dir+'/draft.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK),buf=Buffer.alloc(1025);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size<1||s.size>1024||(s.mode&0o022)!==0)throw Error('Invalid credential');
    let n=0;while(n<buf.length){const count=readSync(fd,buf,n,buf.length-n,null);if(!count)break;n+=count;}
    if(n!==s.size)throw Error('Invalid credential');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,n)));
  }finally{buf.fill(0);closeSync(fd);}
}
if(!process.getuid?.()||process.env.MAIL_COMMERCIAL_DRAFT_READ_ENABLED!=='1'||process.env.LISTEN_PID!==String(process.pid)||process.env.LISTEN_FDS!=='1'||process.argv.length!==2)throw Error('Private socket activation required');
const flag=process.env.MAIL_COMMERCIAL_DRAFT_SYNTHETIC??'0';
if(flag!=='0'&&flag!=='1')throw Error('Invalid reader mode');
const dynamic=process.env.MAIL_COMMERCIAL_DRAFT_DYNAMIC??'0';
if(!['0','1'].includes(dynamic)||dynamic==='1'&&flag!=='0')throw Error('Invalid dynamic reader mode');
const config=dynamic==='0'?permit():undefined;
if(flag==='1'){
  const d=syntheticCommercialDraft();
  if(config.draftId!==d.id||config.draftDigest!==d.digest)throw Error('Synthetic binding mismatch');
}
const real=localOwnerDraftReader('/var/lib/mail-manager/outbox.sqlite');
const reader=dynamic==='1'?async(id:string)=>{
  // Read root-owned exact binding before and after the authoritative ledger
  // read. Removal, expiry or substitution fails closed; no broad access.
  const before=dynamicPermit();
  const draft=await restrictStorageDraftReader(before,real)(id);
  if(JSON.stringify(before)!==JSON.stringify(dynamicPermit()))throw Error('Binding changed');
  return restrictStorageDraftReader(before,async()=>draft)(id);
}:restrictStorageDraftReader(config,flag==='1'?syntheticCommercialReader():real);
const server=makeOwnerDraftServer(reader);
server.listen({fd:3},()=>console.log('COMMERCIAL_PDF_DRAFT_READER_READY'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{server.close();server.closeAllConnections();});
