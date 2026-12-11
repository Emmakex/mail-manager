// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Offer credential and separately installed root-controlled exact destination permit.
import {constants,openSync,fstatSync,readSync,closeSync,lstatSync} from 'node:fs';
import {parsePilotOffer,parsePilotPermit} from './pdf-pilot-protocol.ts';
function read(path:string,root=false){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const bytes=Buffer.alloc(2049);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.nlink!==1||s.size<1||s.size>2048||(s.mode&0o022)!==0||
      root&&(s.uid!==0||s.gid!==process.getgid?.()||(s.mode&0o777)!==0o640))throw Error('PDF pilot credential unavailable');
    let n=0;while(n<=2048){const k=readSync(fd,bytes,n,bytes.length-n,null);if(!k)break;n+=k;}
    if(n!==s.size||n>2048)throw Error('PDF pilot credential unavailable');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n)));
  }finally{bytes.fill(0);closeSync(fd);}
}
export function readOwnerPdfPilotOffer(){
  const dir=process.env.CREDENTIALS_DIRECTORY;
  if(dir!=='/run/credentials/mail-owner-web.service')throw Error('PDF pilot credential unavailable');
  return parsePilotOffer(read(dir+'/pdf-pilot.json'));
}
export function readReviewedPdfPilotPermit(){
  const dir=lstatSync('/run/mail-pdf-pilot');
  if(!dir.isDirectory()||dir.uid!==0||(dir.mode&0o777)!==0o755)throw Error('PDF pilot permit unavailable');
  return parsePilotPermit(read('/run/mail-pdf-pilot/permit.json',true));
}
