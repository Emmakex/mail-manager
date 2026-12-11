// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// CI-only owner identity process, synthetic arm and private ledger.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chmodSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {OwnerSessions} from '../../src/owner-review-session.ts';
import {EpochFencedPdfLab,initializePdfEpochAnchor} from '../../src/pdf-epoch-fenced-lab.ts';
import {PdfOwnerReviewLab} from '../../src/pdf-owner-review-lab.ts';
import {PdfReferenceIntakeLab} from '../../src/pdf-reference-intake-lab.ts';
import {makePdfIntakeSocketLab} from '../../src/pdf-intake-socket-lab.ts';
const dir=process.argv[2],uid=process.getuid!(),gatewayUid=Number(process.argv[3]);
assert.ok(dir.startsWith('/run/mail-pdf-intake-ci.')&&uid!==0&&uid!==gatewayUid);
process.umask(0o077);
const a=join(dir,'anchor'),l=join(dir,'ledger');mkdirSync(a,{mode:0o700});mkdirSync(l,{mode:0o700});
const key=randomBytes(32),anchor=join(a,'anchor.sqlite');
initializePdfEpochAnchor(anchor,key);
const store=new EpochFencedPdfLab(anchor,join(l,'ledger.sqlite'),key);store.initializeFreshLedger();
const password=randomBytes(32).toString('hex'),sessions=new OwnerSessions(async p=>p===password);
let issued=0;
const owner=new PdfOwnerReviewLab(sessions,{issueSynthetic(...args){issued++;return store.issueSynthetic(...args);},consumeSynthetic(...args){return store.consumeSynthetic(...args);}});
const intake=new PdfReferenceIntakeLab(owner);
const ref={download_url:'https://fixture.example.test/a?sig=synthetic',file_id:'fixture-id',mime_type:'application/pdf'};
const digest=createHash('sha256').update('synthetic owner fixture').digest('hex');
intake.armSynthetic(ref,digest,Date.now()+120000);
const server=makePdfIntakeSocketLab({acceptSynthetic(raw){
  const r=intake.acceptSynthetic(raw);
  assert.equal(issued,0);
  assert.throws(()=>owner.review('gateway-token',r.reviewId));
  console.log('PDF_INTAKE_OWNER_REVIEW_ONLY_OK');
  return r;
}});
server.server.listen(join(dir,'owner.sock'));await once(server.server,'listening');chmodSync(join(dir,'owner.sock'),0o600);
console.log('PDF_INTAKE_OWNER_READY');
process.once('SIGTERM',()=>{server.close();intake.close();owner.close();store.close();key.fill(0);});
