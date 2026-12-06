// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed credential location and bounded stdin; dedicated unprivileged process.
import {constants,openSync,fstatSync,closeSync} from 'node:fs';
import {pdfDigestRequest,pdfDigestResult,PDF_DIGEST_LIMIT} from '../src/pdf-digest-protocol.ts';
import {activePdfPermit,retrieveChatGPTPdf} from '../src/chatgpt-pdf-download.ts';
const deny=()=>Error('PDF digest rejected');
function readBounded(fd:number,max:number){
  const buf=Buffer.alloc(max+1);let size=0;
  while(size<=max){
    const n=readFileSyncChunk(fd,buf,size,max+1-size);
    if(!n)break;
    size+=n;if(size>max)throw deny();
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,size));
}
import {readSync as readFileSyncChunkRaw} from 'node:fs';
function readFileSyncChunk(fd:number,buf:Buffer,offset:number,length:number){return readFileSyncChunkRaw(fd,buf,offset,length,null);}
function permit(){
  // systemd LoadCredential copies the root-controlled source into the unit's
  // protected credential directory; never accept an environment-supplied path.
  const path=process.env.CREDENTIALS_DIRECTORY;
  if(!path||!/^\/run\/credentials\/mail-pdf-digest@[^/]+\.service$/.test(path))throw deny();
  const fd=openSync(path+'/permit.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size<1||s.size>1024||(s.mode&0o022)!==0)throw deny();
    const text=readBounded(fd,1024);
    const raw=JSON.parse(text);
    const p=activePdfPermit(raw);
    if(JSON.stringify(p)!==text)throw deny();
    return p;
  }finally{closeSync(fd);}
}
try{
  if(process.getuid?.()===0||process.argv.length!==2)throw deny();
  const text=readBounded(0,PDF_DIGEST_LIMIT);
  const input=pdfDigestRequest.parse(JSON.parse(text));
  if(JSON.stringify(input)!==text)throw deny();
  const result=await retrieveChatGPTPdf(input.download_url,permit(),input.mime_type);
  const output=pdfDigestResult.parse({size:result.size,sha256:result.sha256,mime:result.mime,bytesRetrieved:true,attachmentStored:false,approvalCreated:false,sent:false});
  result.bytes.fill(0); // best effort; runtime may retain other copies.
  process.stdout.write(JSON.stringify(output));
}catch{process.stderr.write('PDF_DIGEST_REJECTED\n');process.exitCode=1;}
