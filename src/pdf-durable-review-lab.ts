// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// 11G.4-B: durable synthetic-only authorization ledger. Never register with MCP.
// Trusted local lab harness supplies the review, identity, clock and 32-byte key.
// No network, document bytes, production authorization or raw reference persistence.
import {DatabaseSync} from 'node:sqlite';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {lstatSync,openSync,closeSync,constants} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {parsePdfReferenceUrl,pdfReferenceSchema} from './pdf-reference-only.ts';

const deny=()=>Error('PDF durable laboratory review rejected.');
const hex=/^[a-f0-9]{64}$/;
const ttl=900000,capacity=128;
type Binding=Readonly<{subject:string;session:string}>;
type Review=Readonly<{reviewed:true;host:string;expectedSha256:string;expiresAt:number}>;
function exact(v:unknown,keys:string[]):v is Record<string,unknown>{
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
}
function identity(v:unknown):v is string{
  return typeof v==='string'&&v.length>0&&v.length<=512&&/^[!-~]+$/.test(v);
}
function keyId(key:Buffer){return createHmac('sha256',key).update('mail-pdf-durable-lab-key-v1').digest('hex');}
function safeParent(path:string){
  if(path!==resolve(path)||process.getuid===undefined)throw deny();
  const d=lstatSync(dirname(path));
  if(!d.isDirectory()||d.uid!==process.getuid()||(d.mode&0o077)!==0)throw deny();
}
function safeFile(path:string){
  safeParent(path);
  const s=lstatSync(path);
  if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o077)!==0)throw deny();
}
function validKey(key:Buffer){
  if(!Buffer.isBuffer(key)||key.length!==32)throw deny();
}
function configure(db:DatabaseSync){
  db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
}
export function initializeDurablePdfLab(path:string,key:Buffer){
  let db:DatabaseSync|undefined;
  try{
    validKey(key);safeParent(path);
    const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
    closeSync(fd);safeFile(path);
    db=new DatabaseSync(path);configure(db);
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL CHECK(version=1), key_id TEXT NOT NULL, last_time INTEGER NOT NULL) STRICT;
      CREATE TABLE pending (nonce_hash TEXT PRIMARY KEY, commitment TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>issued_at)) STRICT;`);
    db.prepare('INSERT INTO meta VALUES (1,1,?,0)').run(keyId(key));
    db.exec('COMMIT');
  }catch{throw deny();}finally{db?.close();}
}
export class DurablePdfReviewLab{
  readonly #db:DatabaseSync;
  readonly #key:Buffer;
  readonly #clock:()=>number;
  constructor(path:string,key:Buffer,clock:()=>number=Date.now){
    let db:DatabaseSync|undefined;
    try{
      validKey(key);safeFile(path);db=new DatabaseSync(path);configure(db);
      const m=db.prepare('SELECT version,key_id,last_time FROM meta WHERE id=1').get();
      if(!m||m.version!==1||m.key_id!==keyId(key)||typeof m.last_time!=='number'||!Number.isSafeInteger(m.last_time)||m.last_time<0)throw deny();
      // Require existing schema, never silently initialize a lost ledger.
      db.prepare('SELECT nonce_hash,commitment,issued_at,expires_at FROM pending LIMIT 0').all();
      this.#db=db;this.#key=Buffer.from(key);this.#clock=clock;
    }catch{db?.close();throw deny();}
  }
  close(){this.#db.close();this.#key.fill(0);}
  #transaction<T>(fn:()=>T):T{
    this.#db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.#db.exec('COMMIT');return result;}
    catch{try{this.#db.exec('ROLLBACK');}catch{/* outcome uncertain: never return success */}throw deny();}
  }
  #time():number|null{
    const m=this.#db.prepare('SELECT last_time FROM meta WHERE id=1').get();
    const now=this.#clock();
    if(!m||typeof m.last_time!=='number'||!Number.isSafeInteger(m.last_time)||!Number.isSafeInteger(now)||now<0||now<m.last_time)return null;
    this.#db.prepare('UPDATE meta SET last_time=? WHERE id=1').run(now);return now;
  }
  #mac(domain:string,data:string){
    return createHmac('sha256',this.#key).update(domain).update('\0').update(data).digest('hex');
  }
  #commit(raw:unknown,binding:Binding,review:Review){
    if(!exact(binding,['subject','session'])||!identity(binding.subject)||!identity(binding.session)||
       !exact(review,['reviewed','host','expectedSha256','expiresAt'])||review.reviewed!==true||
       typeof review.host!=='string'||typeof review.expectedSha256!=='string'||!hex.test(review.expectedSha256)||
       !Number.isSafeInteger(review.expiresAt))throw deny();
    const pdf=pdfReferenceSchema.parse(raw),u=parsePdfReferenceUrl(pdf.download_url);
    // Reserved synthetic domains only, no live destinations even in a simulated review.
    if(!/\.(?:test|invalid)$/.test(u.hostname)||u.hostname!==review.host||pdf.mime_type!=='application/pdf')throw deny();
    return this.#mac('reference-v1',JSON.stringify([binding.subject,binding.session,review.host,pdf.download_url,pdf.file_id,pdf.mime_type,pdf.file_name??null,review.expectedSha256,review.expiresAt]));
  }
  issueSynthetic(raw:unknown,binding:Binding,review:Review):string{
    try{
      const commitment=this.#commit(raw,binding,review);
      const id=randomBytes(32).toString('hex');
      const nonceHash=this.#mac('nonce-v1',id);
      const issued=this.#transaction(()=>{
        const now=this.#time();
        if(now===null||review.expiresAt<=now||review.expiresAt-now>ttl)return false;
        this.#db.prepare('DELETE FROM pending WHERE expires_at<=?').run(now);
        const count=this.#db.prepare('SELECT count(*) AS n FROM pending').get();
        if(!count||typeof count.n!=='number'||count.n>=capacity)return false;
        this.#db.prepare('INSERT INTO pending VALUES (?,?,?,?)').run(nonceHash,commitment,now,review.expiresAt);
        return true;
      });
      if(!issued)throw deny();return id;
    }catch{throw deny();}
  }
  consumeSynthetic(id:string,raw:unknown,binding:Binding,review:Review){
    try{
      if(typeof id!=='string'||!hex.test(id))throw deny();
      const nonceHash=this.#mac('nonce-v1',id);
      // Commit deletion before validation/result. A crash or bad attempt burns the nonce.
      const entry=this.#transaction(()=>{
        const row=this.#db.prepare('DELETE FROM pending WHERE nonce_hash=? RETURNING commitment,issued_at,expires_at').get(nonceHash);
        const now=this.#time();
        if(!row||now===null||typeof row.issued_at!=='number'||typeof row.expires_at!=='number'||now<row.issued_at||now>=row.expires_at)return null;
        return row;
      });
      if(!entry||typeof entry.commitment!=='string'||!hex.test(entry.commitment))throw deny();
      const actual=this.#commit(raw,binding,review);
      if(!timingSafeEqual(Buffer.from(entry.commitment,'hex'),Buffer.from(actual,'hex')))throw deny();
      return {labMatch:true,destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false} as const;
    }catch{throw deny();}
  }
}
