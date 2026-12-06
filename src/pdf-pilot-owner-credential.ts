// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read only the explicitly provisioned owner-side systemd pilot credential.
import {constants,openSync,fstatSync,readSync,closeSync} from 'node:fs';
import {parsePilotPermit} from './pdf-pilot-protocol.ts';
export function readOwnerPdfPilotPermit(){
  const dir=process.env.CREDENTIALS_DIRECTORY;
  if(dir!=='/run/credentials/mail-owner-web.service')throw Error('PDF pilot credential unavailable');
  const fd=openSync(dir+'/pdf-pilot.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const bytes=Buffer.alloc(2049);
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size<1||s.size>2048||(s.mode&0o022)!==0)throw Error('PDF pilot credential unavailable');
    let n=0;while(n<=2048){const k=readSync(fd,bytes,n,bytes.length-n,null);if(!k)break;n+=k;}
    if(n!==s.size||n>2048)throw Error('PDF pilot credential unavailable');
    return parsePilotPermit(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n))));
  }finally{bytes.fill(0);closeSync(fd);}
}
