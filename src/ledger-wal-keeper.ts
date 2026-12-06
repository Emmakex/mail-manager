// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Keep a read-only connection open without a transaction. SQLite manages WAL/SHM.
import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
export function openWalKeeper(path:string){
  const s=lstatSync(path);
  if(!s.isFile()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0)throw Error('unsafe database');
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
    if(db.prepare('PRAGMA journal_mode').get()?.journal_mode!=='wal')throw Error('unexpected journal mode');
    const schema=db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('drafts','suppression')").get();
    if(schema?.n!==2)throw Error('unexpected ledger schema');
    for(const suffix of ['-wal','-shm']){
      const side=lstatSync(path+suffix);
      if(!side.isFile()||side.uid!==s.uid||(side.mode&0o077)!==0)throw Error('unsafe sidecar');
    }
    return db;
  }catch(e){db.close();throw e;}
}
function main(){
  if(process.getuid?.()===0||!process.env.NOTIFY_SOCKET||process.argv.length!==2)throw Error('systemd required');
  const db=openWalKeeper('/var/lib/mail-manager/outbox.sqlite');
  const ready=spawnSync('/usr/bin/systemd-notify',['--ready'],{stdio:'ignore',timeout:5000});
  if(ready.status!==0){db.close();throw Error('readiness notification failed');}
  console.log('MAIL_LEDGER_WAL_READY');
  const timer=setInterval(()=>{},1000);
  let stopping=false;
  const stop=()=>{if(stopping)return;stopping=true;clearInterval(timer);db.close();};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{main();}catch{console.error('MAIL_LEDGER_WAL_FAILED');process.exitCode=1;}
}
