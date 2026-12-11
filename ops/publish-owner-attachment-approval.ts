// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed private entrypoint. No SMTP, path parameters or public interface.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {attachmentApprovalRequest} from '../src/owner-attachment-approval.ts';
import {publishRootAttachmentApproval} from '../src/owner-attachment-publisher.ts';
if(process.getuid?.()!==0||process.argv.length!==3||!/^\d+$/.test(process.argv[2]))throw Error('Private publisher required');
const uid=Number(process.argv[2]);
if(!Number.isSafeInteger(uid)||uid<1||uid>=4294967295)throw Error('Storage identity required');
try{
  const bytes=readFileSync(0);
  if(bytes.length<1||bytes.length>4096)throw Error('Request length');
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes),request=attachmentApprovalRequest.parse(JSON.parse(raw));
  if(JSON.stringify(request)!==raw)throw Error('Request mismatch');
  const plans=new DatabaseSync('/var/lib/mail-manager-owner/review.sqlite',{readOnly:true,allowExtension:false});
  try{
    plans.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
    const ledger=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true,allowExtension:false});
    try{
      ledger.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
      process.stdout.write(JSON.stringify(publishRootAttachmentApproval(plans,ledger,request,uid)));
    }finally{ledger.close();}
  }finally{plans.close();}
}catch{console.error('OWNER_ATTACHMENT_APPROVAL_NOT_CONFIRMED');process.exitCode=1;}
