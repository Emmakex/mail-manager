// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Root-operated read-only recovery inspection; no service or socket exposed.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {parsePublishRequest} from '../src/owner-approval-publisher.ts';
import {reconcileOwnerApproval} from '../src/owner-approval-reconciliation.ts';
import {checkReviewDirectory,REVIEW_DIR} from '../src/reviewed-send.ts';
if(process.getuid?.()!==0||process.argv.length!==2)throw Error('Private reconciliation invocation required');
try{
  const request=parsePublishRequest(readFileSync(0));
  const dir=checkReviewDirectory();
  const plans=new DatabaseSync('/var/lib/mail-manager-owner/review.sqlite',{readOnly:true,allowExtension:false});
  try{
    plans.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
    const ledger=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true,allowExtension:false});
    try{
      ledger.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
      process.stdout.write(JSON.stringify(reconcileOwnerApproval(plans,ledger,request,REVIEW_DIR,0,dir.gid))+'\n');
    }finally{ledger.close();}
  }finally{plans.close();}
}catch{process.stderr.write('OWNER_APPROVAL_RECONCILIATION_UNAVAILABLE\n');process.exitCode=1;}
