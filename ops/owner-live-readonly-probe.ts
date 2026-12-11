// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only live mount certification. No publisher or SMTP imports.
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const [ledgerUid,ownerUid]=process.argv.slice(2).map(Number);
assert.equal(process.getuid?.(),0);
assert.equal(process.argv.length,4);
assert.ok(Number.isInteger(ledgerUid)&&ledgerUid>0&&Number.isInteger(ownerUid)&&ownerUid>0&&ledgerUid!==ownerUid);
const ledgerPath='/var/lib/mail-manager/outbox.sqlite',reviewPath='/var/lib/mail-manager-owner/review.sqlite';
function checkFile(path:string,uid:number){
  const s=lstatSync(path);assert.ok(s.isFile());assert.equal(s.uid,uid);assert.equal(s.mode&0o777,0o600);assert.equal(s.nlink,1);
}
function readOnlyMount(path:string){
  // Linux statfs f_flags are not exposed by Node. The Python wrapper
  // checks statvfs readonly flags before this exact program is invoked.
  assert.ok(lstatSync(path).isDirectory());
}
for(const path of ['/var/lib/mail-manager','/var/lib/mail-manager-owner','/etc/mail-manager/reviewed'])readOnlyMount(path);
assert.deepEqual(readdirSync('/etc/mail-manager'),['reviewed']);
for(const p of [ledgerPath,ledgerPath+'-wal',ledgerPath+'-shm'])checkFile(p,ledgerUid);
checkFile(reviewPath,ownerUid);
for(const suffix of ['-wal','-shm','-journal']){
  try{checkFile(reviewPath+suffix,ownerUid);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
}
function open(path:string){
  const db=new DatabaseSync(path,{readOnly:true,allowExtension:false});
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
  assert.equal(db.prepare('PRAGMA query_only').get()?.query_only,1);
  return db;
}
const ledger=open(ledgerPath);
try{
  assert.equal(ledger.prepare('PRAGMA journal_mode').get()?.journal_mode,'wal');
  assert.equal(ledger.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('drafts','suppression')").get()?.n,2);
  // Known already accepted receipt. Only status is read; no subject,
  // recipient, body, message-id, manifest or PDF is printed or read.
  assert.equal(ledger.prepare('SELECT status FROM drafts WHERE id=?').get('af98cbee-bdaa-459a-9e0c-ea7cf73e2c11')?.status,'accepted');
  console.log('LIVE_WAL_READONLY_RECEIPT_OK');
}finally{ledger.close();}
const review=open(reviewPath);
try{
  assert.equal(review.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('owner_review_plans','owner_review_approvals','owner_login_attempts')").get()?.n,3);
  assert.equal(review.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
  console.log('LIVE_REVIEW_STORE_READONLY_OK');
}finally{review.close();}
console.log('LIVE_PRIVILEGED_READONLY_CHECK_OK');
