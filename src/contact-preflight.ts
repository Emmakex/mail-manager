// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';
import { recipientKey,suppressionKey,hasReplyTable } from './outbox.ts';

export const contactSchema=z.strictObject({
  to:z.email().max(254).regex(/^[^\s,;<>]+$/),
  leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/)
});
export function checkContact(path:string,input:unknown){
  const {to,leadId}=contactSchema.parse(input);
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
    const row=db.prepare('SELECT EXISTS(SELECT 1 FROM suppression WHERE recipient_hash=?) AS blocked, EXISTS(SELECT 1 FROM drafts WHERE lead_id=? OR recipient_key=?) AS reserved').get(suppressionKey(to),leadId,recipientKey(to));
    if(!row||![0,1].includes(row.blocked as number)||![0,1].includes(row.reserved as number))throw Error('Invalid ledger state');
    const replyReserved=hasReplyTable(db)&&!!db.prepare('SELECT 1 FROM reply_drafts WHERE lead_id=? OR recipient_key=?').get(leadId,recipientKey(to));
    return {blocked:row.blocked===1,reserved:row.reserved===1||replyReserved};
  }finally{db.close();}
}
