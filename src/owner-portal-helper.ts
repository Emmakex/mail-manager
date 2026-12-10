// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed unprivileged helper invocation. No shell, request paths or secret args.
import {spawn} from 'node:child_process';
import {MAX_PDF} from './reviewed-send.ts';
export function ownerHelper(operation:'login'|'pdf',request:unknown,credentialDirectory:string):Promise<Buffer>{
 if(process.getuid?.()===0||!/^\/run\/credentials\/[A-Za-z0-9_.@-]+$/.test(credentialDirectory))
  throw Error('Unprivileged systemd credentials required');
 const input=Buffer.from(JSON.stringify(request));
 if(input.length>8192)throw Error('Helper input exceeds limit');
 return new Promise((resolve,reject)=>{
  const child=spawn('/usr/bin/python3',['-B','/opt/mail-manager/bridge/owner_portal_helper.py',operation],{
   cwd:'/opt/mail-manager',env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',CREDENTIALS_DIRECTORY:credentialDirectory},
   stdio:['pipe','pipe','ignore']
  });
  const chunks:Buffer[]=[];let total=0,settled=false;
  const fail=()=>{if(settled)return;settled=true;clearTimeout(timer);child.kill('SIGKILL');reject(Error('Private helper unavailable'));};
  const timer=setTimeout(fail,45000);
  child.on('error',fail);child.stdin.on('error',fail);
  child.stdout.on('data',(b:Buffer)=>{total+=b.length;if(total>(operation==='login'?4096:MAX_PDF)){fail();return;}chunks.push(b);});
  child.on('close',code=>{if(settled)return;if(code!==0){fail();return;}settled=true;clearTimeout(timer);resolve(Buffer.concat(chunks));});
  child.stdin.end(input);
 });
}
