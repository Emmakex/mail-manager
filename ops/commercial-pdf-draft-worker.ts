// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only service, separate from the owner and gateway sockets.
import {constants,openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {makeOwnerDraftServer,localOwnerDraftReader} from '../src/owner-draft-reader.ts';
import {syntheticCommercialReader,syntheticCommercialDraft} from '../src/commercial-pdf-synthetic-draft.ts';
import {restrictStorageDraftReader} from '../src/commercial-pdf-draft-reader.ts';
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
const config=permit();
if(flag==='1'){
  const d=syntheticCommercialDraft();
  if(config.draftId!==d.id||config.draftDigest!==d.digest)throw Error('Synthetic binding mismatch');
}
const server=makeOwnerDraftServer(restrictStorageDraftReader(config,flag==='1'?syntheticCommercialReader():localOwnerDraftReader('/var/lib/mail-manager/outbox.sqlite')));
server.listen({fd:3},()=>console.log('COMMERCIAL_PDF_DRAFT_READER_READY'));
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{server.close();server.closeAllConnections();});
