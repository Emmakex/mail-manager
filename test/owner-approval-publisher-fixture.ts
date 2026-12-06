// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Test-only entry, never installed on OVH.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,lstatSync} from 'node:fs';
import {basename,join} from 'node:path';
import {parsePublishRequest,readPublicationCandidate,writeExclusiveTextManifest} from '../src/owner-approval-publisher.ts';
const dir=process.argv[2];
if(!dir||!basename(dir).startsWith('mail-owner-cross-')||process.getuid?.()===0)throw Error('Non-root disposable fixture required');
const request=parsePublishRequest(readFileSync(0));
const plans=new DatabaseSync(join(dir,'review.sqlite'),{readOnly:true,allowExtension:false});
try{
  const ledger=new DatabaseSync(join(dir,'outbox.sqlite'),{readOnly:true,allowExtension:false});
  try{
    plans.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    ledger.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    const manifest=readPublicationCandidate(plans,ledger,request);
    const st=lstatSync(dir);
    process.stdout.write(JSON.stringify(writeExclusiveTextManifest(dir,st.uid,st.gid,manifest)));
  }finally{ledger.close();}
}finally{plans.close();}
