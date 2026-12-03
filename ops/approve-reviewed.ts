// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Root-only, explicit immutable draft and reviewed PDF approval. Never sends.
import { DatabaseSync } from 'node:sqlite';
import { constants,openSync,fstatSync,readFileSync,closeSync,writeFileSync,chownSync,chmodSync,unlinkSync } from 'node:fs';
import { validateDraft,suppressionKey } from '../src/outbox.ts';
import { REVIEW_DIR,MAX_PDF,checkReviewDirectory,reviewedSchema,validatePdf } from '../src/reviewed-send.ts';
import * as z from 'zod/v4';
if(process.getuid?.()!==0)throw Error('Root owner required');
const [id,digest,pdfPath,pdfHash,filename,...extra]=process.argv.slice(2);
z.uuid().parse(id);
if(extra.length||!digest||!/^[a-f0-9]{64}$/.test(digest)||!(pdfPath===undefined&&pdfHash===undefined&&filename===undefined||pdfPath&&pdfHash&&filename))throw Error('Usage: ID DIGEST [PDF_PATH PDF_SHA256 FILENAME]');
const dir=checkReviewDirectory();
const db=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true});
let staged=false,manifestCreated=false;
const pdfTarget=REVIEW_DIR+'/'+id+'.pdf',target=REVIEW_DIR+'/'+id+'.json';
try{
  const row=db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  if(!row||row.status!=='prepared')throw Error('Draft unavailable or not prepared');
  const draft=validateDraft(row as Parameters<typeof validateDraft>[0]);
  if(draft.digest!==digest||db.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(draft.to)))throw Error('Draft mismatch or suppressed');
  let attachment:unknown,bytes:Buffer|undefined;
  if(pdfPath){
    const fd=openSync(pdfPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const s=fstatSync(fd);
      if(!s.isFile()||s.size<5||s.size>MAX_PDF)throw Error('Invalid PDF size');
      bytes=readFileSync(fd);
      if(bytes.length!==s.size)throw Error('PDF changed');
    }finally{closeSync(fd);}
    attachment={filename,sha256:pdfHash,size:bytes.length};
  }
  const approval=reviewedSchema.parse({id,digest,expiresAt:Date.now()+3600000,format:'html-v1',...(attachment?{attachment}:{})});
  if(bytes&&approval.attachment){
    validatePdf(bytes,approval.attachment);
    writeFileSync(pdfTarget,bytes,{flag:'wx',mode:0o600});staged=true;
    chownSync(pdfTarget,0,dir.gid);chmodSync(pdfTarget,0o640);
  }
  writeFileSync(target,JSON.stringify(approval),{flag:'wx',mode:0o600});manifestCreated=true;
  chownSync(target,0,dir.gid);chmodSync(target,0o640);
  console.log('Exact reviewed presentation approved for one attempt within one hour. No message sent.');
}catch(error){if(manifestCreated)unlinkSync(target);if(staged)unlinkSync(pdfTarget);throw error;}finally{db.close();}
