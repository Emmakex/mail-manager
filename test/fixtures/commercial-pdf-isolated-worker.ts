// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {CommercialStorageWorker} from '../../src/commercial-pdf-worker.ts';
import {stageCommercialPdf,readStagedCommercialPdf,cleanupCommercialPdfStage} from '../../src/commercial-pdf-stage.ts';
import {draft,pdf,key,reference,reviewId,binding} from './commercial-pdf-isolated-common.ts';
const root=process.argv[2],mode=process.argv[3],uid=process.getuid?.();
assert.ok(uid&&/^\/run\/mail-commercial-ci\.[a-zA-Z0-9]+$/.test(root));
const state=join(root,'private'),dir=join(state,'packages');
assert.equal(lstatSync(state).uid,uid);assert.equal(lstatSync(state).mode&0o777,0o700);
process.umask(0o077);
const db=new DatabaseSync(join(state,'receipts.sqlite'));
const worker=new CommercialStorageWorker(db,key,async id=>{assert.equal(id,draft.id);return draft;},async (ref,b)=>{
  assert.equal(ref,reference);assert.deepEqual(b,binding(b.expiresAt));return Buffer.from(pdf);
},(b,bytes,t)=>stageCommercialPdf(dir,uid,b,bytes,t));
try{
  if(mode==='worker'){
    const raw=JSON.parse(readFileSync(0,'utf8'));
    const result=await worker.execute(raw,()=>true);
    process.stdout.write(JSON.stringify(result));
  }else if(mode==='verify-cleanup'){
    const r=worker.receipt(reviewId);assert.equal(r.state,'stored');
    if(r.state!=='stored')throw Error('missing receipt');
    const b=binding(r.receipt.expiresAt),stored=readStagedCommercialPdf(dir,uid,b,draft,Date.now());
    try{assert.deepEqual(stored.bytes,pdf);}finally{stored.bytes.fill(0);}
    // Advance the retention clock only in this synthetic certification.
    assert.equal(cleanupCommercialPdfStage(dir,uid,b.expiresAt+1).removed,1);
    assert.deepEqual(readdirSync(dir),[]);
    console.log('COMMERCIAL_ISOLATED_INTEGRITY_AND_EXPIRY_OK');
  }else throw Error('fixture mode');
}finally{db.close();key.fill(0);}
