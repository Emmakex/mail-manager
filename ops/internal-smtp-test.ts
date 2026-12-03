// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Local privileged operator invokes this with a dedicated systemd transient unit.
// Never exposed by MCP. No caller-supplied recipient, body or sender.
import { lstatSync } from 'node:fs';
import { loadConfig,selectMailbox } from '../src/config.ts';
import { Outbox } from '../src/outbox.ts';
import { sendOne } from '../src/send.ts';
import { testBrand,testPath,prepareInternal,executeInternal,TEST_RECIPIENT } from '../src/internal-smtp-test.ts';

async function main(){
  const [action,brandRaw,expected,...extra]=process.argv.slice(2);
  if(extra.length||!brandRaw||!(action==='prepare'&&!expected||action==='send'&&/^[a-f0-9]{64}$/.test(expected??'')))throw Error('Invalid command');
  const brand=testBrand(brandRaw);
  const productionPath='/var/lib/mail-manager/outbox.sqlite';
  const st=lstatSync(productionPath);
  if(!st.isFile()||st.uid===0||process.getuid?.()!==st.uid||(st.mode&0o077)!==0)throw Error('Dedicated database owner required');
  if(process.env.MAIL_MANAGER_SEND_ENABLED!=='false')throw Error('General sending must remain disabled');
  const account=selectMailbox(loadConfig('/etc/mail-manager/mailboxes.json'),brand);
  process.umask(0o077);
  const production=new Outbox(productionPath);
  let box:Outbox|undefined;
  try{
    box=new Outbox(testPath(brand));
    if(action==='prepare'){
      const d=prepareInternal(box,production,brand,account.mailbox.address);
      console.log(JSON.stringify({brand,from:account.mailbox.address,to:TEST_RECIPIENT,id:d.id,digest:d.digest,status:d.status,sendingEnabled:false}));
    }else{
      const receipt=await executeInternal(box,production,brand,account.mailbox.address,expected,(draft,messageId)=>sendOne(account.mailbox,account.password,draft,messageId));
      console.log(JSON.stringify(receipt));
      if(receipt.status!=='accepted')process.exitCode=2;
    }
  }finally{box?.close();production.close();}
}
main().catch(()=>{console.error('Internal certification blocked or failed; inspect receipt before any further action. No automatic retry.');process.exitCode=1;});
