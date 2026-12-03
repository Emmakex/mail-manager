// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Owner-only local CLI; never exposed as an MCP tool.
import { DatabaseSync } from 'node:sqlite';
import { lstatSync,writeFileSync } from 'node:fs';
import { validateDraft,suppressionKey } from '../src/outbox.ts';
import * as z from 'zod/v4';

if(process.getuid?.()!==0)throw Error('Root owner required');
const [action,id,expected]=process.argv.slice(2);
if(!['preview','approve'].includes(action??'')||!id)throw Error('Usage: preview ID | approve ID DIGEST');
z.uuid().parse(id);
const db=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true});
try{
  const row=db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  if(!row||row.status!=='prepared')throw Error('Draft unavailable or not prepared');
  const draft=validateDraft(row as Parameters<typeof validateDraft>[0]);
  if(action==='preview'){
    // Escape non-ASCII and controls so email text cannot manipulate the terminal.
    console.log(JSON.stringify(draft,null,2).replace(/[^\x20-\x7e\n]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
  }else{
    if(db.prepare('SELECT 1 FROM suppression WHERE recipient_hash=?').get(suppressionKey(draft.to)))throw Error('Recipient blocked');
    if(expected!==draft.digest)throw Error('Digest must exactly match reviewed draft');
    const dir='/etc/mail-manager/approvals';
    const stat=lstatSync(dir);
    if(!stat.isDirectory()||stat.uid!==0||(stat.mode&0o022)!==0)throw Error('Unsafe approval directory');
    writeFileSync(dir+'/'+id+'.json',JSON.stringify({id,digest:draft.digest,expiresAt:Date.now()+3600000}),{mode:0o644,flag:'wx'});
    console.log('Approved exact draft for one attempt within one hour. No message sent.');
  }
}finally{db.close();}
