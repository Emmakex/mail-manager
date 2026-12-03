// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Local-only maintenance CLI. Invoke via sudo -u mail-manager. Never pass an address in argv.
import { lstatSync,readFileSync } from 'node:fs';
import { Outbox,suppressionReason } from '../src/outbox.ts';

const path='/var/lib/mail-manager/outbox.sqlite';
const st=lstatSync(path);
if(!st.isFile()||process.getuid?.()!==st.uid||st.uid===0||(st.mode&0o077)!==0)throw Error('Run as dedicated database owner');
const [action,reason,...extra]=process.argv.slice(2);
if(extra.length||!(action==='check'&&!reason||action==='block'&&suppressionReason.safeParse(reason).success))throw Error('Usage: check | block REASON; address on stdin');
const address=readFileSync(0,'utf8').trim();
if(address.length>254||/[\r\n]/.test(address))throw Error('Invalid address input');
const box=new Outbox(path);
try{
  const result=action==='block'?box.suppress(address,reason):{blocked:box.isSuppressed(address)};
  console.log(JSON.stringify(result));
}catch{throw Error('Suppression operation failed');}finally{box.close();}
