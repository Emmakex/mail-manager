// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,chmodSync,readFileSync,writeFileSync,symlinkSync,readdirSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sha256} from '../src/reviewed-send.ts';
import {stageCommercialPdf,readStagedCommercialPdf,cleanupCommercialPdfStage} from '../src/commercial-pdf-stage.ts';
const uid=process.getuid?.()??0;
const now=100000;
const pdf=Buffer.from('%PDF-1.4\nprivate synthetic fixture');
const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+60000};
const draft={id:binding.draftId,digest:binding.draftDigest};
function fixture(fn:(dir:string)=>void){const dir=mkdtempSync(join(tmpdir(),'commercial-stage-'));chmodSync(dir,0o700);try{fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}}
test('one immutable stage bound to exact draft and PDF, not an approval',{skip:uid===0},()=>fixture(dir=>{
  const r=stageCommercialPdf(dir,uid,binding,pdf,now);
  assert.equal(r.attachmentStored,true);assert.equal(r.approvalCreated,false);assert.equal(r.sent,false);
  assert.deepEqual(readdirSync(dir),[binding.reviewId+'.stage']);
  assert.throws(()=>stageCommercialPdf(dir,uid,binding,pdf,now));
  const result=readStagedCommercialPdf(dir,uid,binding,draft,now+1);
  try{assert.deepEqual(result.bytes,pdf);assert.deepEqual(result.attachment,binding.attachment);}finally{result.bytes.fill(0);}
  assert.throws(()=>readStagedCommercialPdf(dir,uid,binding,{...draft,digest:'c'.repeat(64)},now+1));
  assert.throws(()=>readStagedCommercialPdf(dir,uid,{...binding,attachment:{...binding.attachment,filename:'another.pdf'}},draft,now+1));
  assert.throws(()=>readStagedCommercialPdf(dir,uid,binding,draft,binding.expiresAt));
}));
test('reject diagnostic receipts, unsafe names, corrupt bytes and symlink targets',{skip:uid===0},()=>fixture(dir=>{
  assert.throws(()=>stageCommercialPdf(dir,uid,{reviewId:binding.reviewId,state:'verified',sha256:binding.attachment.sha256},pdf,now));
  assert.throws(()=>stageCommercialPdf(dir,uid,{...binding,attachment:{...binding.attachment,filename:'../unsafe.pdf'}},pdf,now));
  assert.throws(()=>stageCommercialPdf(dir,uid,binding,Buffer.from('%PDF-1.4\nwrong'),now));
  assert.throws(()=>stageCommercialPdf(dir,uid,binding,pdf,binding.expiresAt));
  assert.deepEqual(readdirSync(dir),[]);
  stageCommercialPdf(dir,uid,binding,pdf,now);
  const path=join(dir,binding.reviewId+'.stage'),raw=readFileSync(path);raw[raw.length-1]^=1;writeFileSync(path,raw);
  assert.throws(()=>readStagedCommercialPdf(dir,uid,binding,draft,now+1));
  const other={...binding,reviewId:'d'.repeat(64)};
  symlinkSync(path,join(dir,other.reviewId+'.stage'));
  assert.throws(()=>stageCommercialPdf(dir,uid,other,pdf,now));
  assert.throws(()=>readStagedCommercialPdf(dir,uid,other,draft,now+1));
}));

test('cleanup unlinks only expired stage and abandoned private temporary files',{skip:uid===0},()=>fixture(dir=>{
  const clock=Date.now(),a={...binding,expiresAt:clock+60000},b={...binding,reviewId:'e'.repeat(64),expiresAt:clock+120000};
  stageCommercialPdf(dir,uid,a,pdf,clock);
  stageCommercialPdf(dir,uid,b,pdf,clock);
  const old=join(dir,'.'+'f'.repeat(64)+'.tmp');
  writeFileSync(old,pdf,{mode:0o600});utimesSync(old,new Date(clock-7200000),new Date(clock-7200000));
  const other=join(dir,'unrelated');writeFileSync(other,'keep',{mode:0o600});
  symlinkSync(other,join(dir,'c'.repeat(64)+'.stage'));
  assert.deepEqual(cleanupCommercialPdfStage(dir,uid,clock+60001),{removed:2,retained:1,requiresReview:2});
  assert.equal(readFileSync(other,'utf8'),'keep');
  const r=readStagedCommercialPdf(dir,uid,b,draft,clock+60001);r.bytes.fill(0);
}));
