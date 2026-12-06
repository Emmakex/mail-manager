// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Real digest-only worker candidate. Requires explicit systemd permit and private
// runtime state. No DNS, file writes except one-use marker, attachment or SMTP.
import {constants,openSync,fstatSync,lstatSync,closeSync,readSync,writeSync,fsyncSync} from 'node:fs';
import {parsePilotPermit,parsePilotRequest,pilotDigestReceipt} from '../src/pdf-pilot-protocol.ts';
import {retrieveChatGPTPdfPinned} from '../src/chatgpt-pdf-download.ts';
const deny=()=>Error('PDF pilot unavailable.');
function readBounded(fd:number,max:number){
  const buf=Buffer.alloc(max+1);let size=0;
  try{
    while(size<=max){
      const n=readSync(fd,buf,size,max+1-size,null);if(!n)break;
      size+=n;if(size>max)throw deny();
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,size)));
  }finally{buf.fill(0);}
}
function credential(){
  const d=process.env.CREDENTIALS_DIRECTORY;
  if(!d||!/^\/run\/credentials\/mail-pdf-pilot@[^/]+\.service$/.test(d))throw deny();
  const fd=openSync(d+'/permit.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size<1||s.size>2048||(s.mode&0o022)!==0)throw deny();
    return parsePilotPermit(readBounded(fd,2048));
  }finally{closeSync(fd);}
}
function consume(id:string){
  const path='/run/mail-pdf-pilot-state',s=lstatSync(path);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o700)throw deny();
  const fd=openSync(path+'/'+id+'.used',constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{writeSync(fd,'consumed\n');fsyncSync(fd);}finally{closeSync(fd);}
  const dir=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{fsyncSync(dir);}finally{closeSync(dir);}
}
try{
  if(!process.getuid?.()||process.argv.length!==2||process.env.MAIL_PDF_PILOT_ENABLED!=='1')throw deny();
  const permit=credential(),r=parsePilotRequest(readBounded(0,16384),permit);
  // Burn before network access. Keep this directory until permit retirement.
  consume(permit.pilotId);
  const result=await retrieveChatGPTPdfPinned(r.download_url,{host:r.host,expiresAt:r.expiresAt},permit.address,r.expectedSha256);
  try{
    process.stdout.write(JSON.stringify(pilotDigestReceipt.parse({size:result.size,sha256:result.sha256,mime:result.mime,bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false})));
  }finally{result.bytes.fill(0);}
}catch{process.stderr.write('PDF_PILOT_REJECTED\n');process.exitCode=1;}
