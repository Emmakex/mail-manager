// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// 11G.4-C2: synthetic epoch fence. Independent anchor must NOT be restored with ledger.
// Offline trusted harness only. No MCP registration, network or real authorizations.
import {DatabaseSync} from 'node:sqlite';
import {createHmac,randomBytes} from 'node:crypto';
import {lstatSync,realpathSync,openSync,closeSync,constants} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {DurablePdfReviewLab,initializeDurablePdfLab} from './pdf-durable-review-lab.ts';

const deny=()=>Error('PDF epoch laboratory rejected.');
const hex=/^[a-f0-9]{64}$/;
type Binding=Parameters<DurablePdfReviewLab['consumeSynthetic']>[2];
type Review=Parameters<DurablePdfReviewLab['consumeSynthetic']>[3];
function privateParent(path:string){
  const dir=dirname(path),s=lstatSync(dir);
  if(path!==resolve(path)||realpathSync(dir)!==dir||!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0)throw deny();
  return dir;
}
function privateFile(path:string){
  privateParent(path);
  const s=lstatSync(path);
  if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o077)!==0)throw deny();
}
function masterId(master:Buffer){
  if(!Buffer.isBuffer(master)||master.length!==32)throw deny();
  return createHmac('sha256',master).update('mail-pdf-epoch-anchor-v1').digest('hex');
}
function config(db:DatabaseSync){db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');}
export function initializePdfEpochAnchor(path:string,master:Buffer){
  let db:DatabaseSync|undefined;
  try{
    const id=masterId(master);privateParent(path);
    const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);closeSync(fd);
    privateFile(path);db=new DatabaseSync(path);config(db);
    db.exec('BEGIN IMMEDIATE; CREATE TABLE anchor (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL CHECK(version=1), master_id TEXT NOT NULL, epoch TEXT NOT NULL) STRICT;');
    db.prepare('INSERT INTO anchor VALUES (1,1,?,?)').run(id,randomBytes(32).toString('hex'));
    db.exec('COMMIT');
  }catch{throw deny();}finally{db?.close();}
}
function withAnchor<T>(path:string,master:Buffer,fn:(db:DatabaseSync,epoch:string)=>T):T{
  let db:DatabaseSync|undefined;
  try{
    const id=masterId(master);privateFile(path);
    db=new DatabaseSync(path);config(db);db.exec('BEGIN IMMEDIATE');
    const row=db.prepare('SELECT version,master_id,epoch FROM anchor WHERE id=1').get();
    if(!row||row.version!==1||row.master_id!==id||typeof row.epoch!=='string'||!hex.test(row.epoch))throw deny();
    const result=fn(db,row.epoch);
    db.exec('COMMIT');return result;
  }catch{try{db?.exec('ROLLBACK');}catch{/* fail closed */}throw deny();}
  finally{db?.close();}
}
// Explicit recovery action only. Caller must quiesce workers before restoring files.
// No automatic initialization, migration or re-authorization of old nonces.
export function rotatePdfEpochAfterRestore(path:string,master:Buffer){
  withAnchor(path,master,(db,old)=>{
    const next=randomBytes(32).toString('hex');
    if(next===old)throw deny();
    if(db.prepare('UPDATE anchor SET epoch=? WHERE id=1 AND epoch=?').run(next,old).changes!==1)throw deny();
  });
}
export class EpochFencedPdfLab{
  readonly #anchor:string;
  readonly #ledger:string;
  readonly #master:Buffer;
  readonly #clock:()=>number;
  constructor(anchor:string,ledger:string,master:Buffer,clock:()=>number=Date.now){
    try{
      masterId(master);
      const a=privateParent(anchor),l=privateParent(ledger);
      // Sibling directories only in this lab: no common backup subtree assumption.
      if(a===l||a.startsWith(l+'/')||l.startsWith(a+'/'))throw deny();
      this.#anchor=anchor;this.#ledger=ledger;this.#master=Buffer.from(master);this.#clock=clock;
    }catch{throw deny();}
  }
  close(){this.#master.fill(0);}
  #withKey<T>(fn:(key:Buffer)=>T):T{
    return withAnchor(this.#anchor,this.#master,(_db,epoch)=>{
      const key=createHmac('sha256',this.#master).update('mail-pdf-epoch-ledger-v1\0').update(epoch).digest();
      try{return fn(key);}finally{key.fill(0);}
    });
  }
  initializeFreshLedger(){this.#withKey(key=>initializeDurablePdfLab(this.#ledger,key));}
  #withLedger<T>(fn:(lab:DurablePdfReviewLab)=>T):T{
    return this.#withKey(key=>{
      const lab=new DurablePdfReviewLab(this.#ledger,key,this.#clock);
      try{return fn(lab);}finally{lab.close();}
    });
  }
  issueSynthetic(raw:unknown,binding:Binding,review:Review){
    return this.#withLedger(lab=>lab.issueSynthetic(raw,binding,review));
  }
  consumeSynthetic(nonce:string,raw:unknown,binding:Binding,review:Review){
    return this.#withLedger(lab=>lab.consumeSynthetic(nonce,raw,binding,review));
  }
}
