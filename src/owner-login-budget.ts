// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Persistent single-owner login budget. No credentials or IP addresses stored.
import type {DatabaseSync} from 'node:sqlite';
const WINDOW=300000,LIMIT=5;
export function persistentOwnerLoginBudget(db:DatabaseSync):(now:number)=>boolean{
  db.exec("PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS owner_login_attempts(at INTEGER NOT NULL);");
  return now=>{
    if(!Number.isSafeInteger(now)||now<0)throw Error('Invalid clock');
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('DELETE FROM owner_login_attempts WHERE at<=?').run(now-WINDOW);
      const n=db.prepare('SELECT count(*) AS n FROM owner_login_attempts').get()?.n;
      if(typeof n!=='number'||n>=LIMIT){db.exec('COMMIT');return false;}
      db.prepare('INSERT INTO owner_login_attempts(at) VALUES(?)').run(now);
      db.exec('COMMIT');return true;
    }catch(error){db.exec('ROLLBACK');throw error;}
  };
}
