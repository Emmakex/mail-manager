// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Test-only fixed subprocess launcher. No actual network or operator credentials.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {separatedPdfRequest,separatedPdfReceipt,type SeparatedPdfRequest} from './pdf-separated-worker-protocol.ts';
const entry=fileURLToPath(new URL('../test/fixtures/pdf-separated-worker.ts',import.meta.url));
const deny=()=>Error('PDF separated laboratory worker rejected.');
export async function runSeparatedPdfFixture(raw:SeparatedPdfRequest,signal:AbortSignal){
  const input=separatedPdfRequest.parse(raw);
  if(signal.aborted||Date.now()>=input.expiresAt)throw deny();
  return new Promise<ReturnType<typeof separatedPdfReceipt.parse>>((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',"import {pathToFileURL} from 'node:url';await import(pathToFileURL(process.argv[1]).href);",entry],
      {stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
    let out='',done=false;
    const finish=(error:boolean)=>{
      if(done)return;done=true;
      clearTimeout(timer);signal.removeEventListener('abort',abort);
      if(error){child.kill('SIGKILL');reject(deny());}
    };
    const abort=()=>finish(true);
    const timer=setTimeout(abort,Math.min(12000,Math.max(0,input.expiresAt-Date.now())));
    signal.addEventListener('abort',abort,{once:true});
    child.on('error',abort);
    child.stdin.on('error',abort);
    child.stdout.on('data',chunk=>{
      if(done)return;out+=String(chunk);
      if(Buffer.byteLength(out)>4096)abort();
    });
    child.on('close',code=>{
      if(done)return;
      try{
        if(code!==0||signal.aborted||Date.now()>=input.expiresAt)throw deny();
        const result=separatedPdfReceipt.parse(JSON.parse(out));
        if(result.sha256!==input.expectedSha256)throw deny();
        finish(false);resolve(result);
      }catch{abort();}
    });
    if(signal.aborted){abort();return;}
    child.stdin.end(JSON.stringify(input));
  });
}
