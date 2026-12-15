// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Never construct Outbox (which creates/migrates tables). Existing DB, readOnly and query_only.
import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import {checkContact} from './contact-preflight.ts';
import {lookupDraftRow} from './outbox.ts';
import {ledgerContactSchema,ledgerReceiptSchema,type LedgerReads} from './ledger-read-tools.ts';
const rowSchema=z.strictObject({id:z.uuid(),brand:z.enum(['kairoseth','iaempleado','fliparas']),leadId:z.string().regex(/^LEAD-[0-9]{4,12}$/),status:z.enum(['prepared','sending','accepted','uncertain']),messageId:z.string().max(500).nullable(),updatedAt:z.number().int().nonnegative()});
function existing(path:string){
  const s=lstatSync(path);if(!s.isFile()||s.uid!==process.getuid?.()||(s.mode&0o022)!==0)throw Error('unsafe ledger');
}
export function createLedgerQueries(path:string):LedgerReads{
  return {
    contact:async input=>{existing(path);return checkContact(path,ledgerContactSchema.parse(input));},
    receipt:async input=>{
      const {id}=ledgerReceiptSchema.parse(input);existing(path);
      const db=new DatabaseSync(path,{readOnly:true});
      try{
        db.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON;');
        const {row}=lookupDraftRow(db,id);
        const result=rowSchema.parse({id:row.id,brand:row.brand,leadId:row.lead_id,status:row.status,messageId:row.message_id,updatedAt:row.updated_at});
        if(result.id!==id)throw Error('receipt mismatch');
        return {...result,deliveryConfirmed:false};
      }finally{db.close();}
    }
  };
}
