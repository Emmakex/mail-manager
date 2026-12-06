// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPdfDigestClient} from '../src/pdf-digest-client.ts';
import {createHash} from 'node:crypto';
const fixture={download_url:'https://files.example.invalid/fixture?sig=synthetic',mime_type:'application/pdf' as const};
test('real Node client to Python peer gate to Node PDF collector, no network',{skip:process.getuid?.()===0,timeout:25000},async()=>{
  for(const mode of ['allow','deny']){
    const dir=mkdtempSync(join(tmpdir(),'mail-pdf-cross-')),socket=join(dir,'sock');
    const child=spawn('python3',['-I','-B','ops/pdf-digest-lab.py',socket,mode],{stdio:['ignore','pipe','pipe']});
    const exited=once(child,'exit');
    try{
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('lab startup timeout')),5000);
        let ready='';
        child.stdout.on('data',data=>{
          ready+=data.toString();
          if(ready==='READY\n'){clearTimeout(timer);resolve();}
          else if(ready.length>64){clearTimeout(timer);reject(Error('unexpected readiness'));}
        });
        child.once('error',e=>{clearTimeout(timer);reject(e);});
        child.once('exit',()=>{clearTimeout(timer);reject(Error('lab exited before ready'));});
      });
      const client=createPdfDigestClient(socket);
      if(mode==='deny')await assert.rejects(client(fixture));
      else{
        const pdf=Buffer.from('%PDF-1.7\nsynthetic transport fixture\n%%EOF\n');
        assert.deepEqual(await client(fixture),{size:pdf.length,sha256:createHash('sha256').update(pdf).digest('hex'),mime:'application/pdf',bytesRetrieved:true,attachmentStored:false,approvalCreated:false,sent:false});
      }
      assert.equal((await exited)[0],0);
    }finally{
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await exited.catch(()=>{});
      rmSync(dir,{recursive:true,force:true});
    }
  }
});
