// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Invoked only by the UID-authenticated socket broker. No CLI paths or flags.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {parsePublishRequest,publishRootTextApproval} from '../src/owner-approval-publisher.ts';
if(process.getuid?.()!==0||process.argv.length!==2)throw Error('Private publisher invocation required');
try{
  const request=parsePublishRequest(readFileSync(0));
  const plans=new DatabaseSync('/var/lib/mail-manager-owner/review.sqlite',{readOnly:true,allowExtension:false});
  try{
    plans.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
    const ledger=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true,allowExtension:false});
    try{
      ledger.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
      const result=publishRootTextApproval(plans,ledger,request);
      process.stdout.write(JSON.stringify(result));
    }finally{ledger.close();}
  }finally{plans.close();}
}catch{process.stderr.write('OWNER_APPROVAL_NOT_CONFIRMED\n');process.exitCode=1;}
