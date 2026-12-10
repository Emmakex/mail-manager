// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed local Unix channel. No fallback or automatic retry.
import {createConnection} from 'node:net';
import * as z from 'zod/v4';
import {publishRequestSchema,type PublishRequest} from './owner-approval-publisher.ts';
import {attachmentApprovalRequest} from './owner-attachment-approval.ts';
export const OWNER_APPROVAL_SOCKET='/run/mail-owner-approval.sock';
export const publicationReceiptSchema=z.strictObject({id:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.number().int().positive(),approved:z.literal(true),sent:z.literal(false)});
export type PublicationReceipt=z.infer<typeof publicationReceiptSchema>;
export type OwnerApprovalPublisher=(request:PublishRequest)=>Promise<PublicationReceipt>;
const LIMIT=4096;
const uncertain=()=>Error('Approval not confirmed; reconcile exact record before retry');
function approvalChannel<T extends {draftId:string;digest:string}>(socketPath:string,schema:z.ZodType<T>){
  return async(raw:T)=>{
    const input=schema.parse(raw),bytes=Buffer.from(JSON.stringify(input));
    return await new Promise<PublicationReceipt>((resolve,reject)=>{
      const conn=createConnection({path:socketPath,allowHalfOpen:true});
      const header=Buffer.alloc(4);header.writeUInt32BE(bytes.length);
      const parts:Buffer[]=[];let total=0;
      const timer=setTimeout(()=>conn.destroy(uncertain()),12000);
      conn.on('error',()=>reject(uncertain()));
      conn.on('close',()=>{clearTimeout(timer);reject(uncertain());});
      conn.on('connect',()=>conn.end(Buffer.concat([header,bytes])));
      conn.on('data',part=>{total+=part.length;if(total>LIMIT+4){conn.destroy(uncertain());return;}parts.push(part);});
      conn.on('end',()=>{
        try{
          const frame=Buffer.concat(parts);
          if(frame.length<5||frame.readUInt32BE(0)!==frame.length-4)throw uncertain();
          const response=z.strictObject({ok:z.literal(true),result:publicationReceiptSchema}).parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(frame.subarray(4))));
          if(response.result.id!==input.draftId||response.result.digest!==input.digest)throw uncertain();
          resolve(response.result);
        }catch{reject(uncertain());}finally{conn.destroy();}
      });
    });
  };
}

export function createOwnerApprovalClient(socketPath=OWNER_APPROVAL_SOCKET):OwnerApprovalPublisher{
  return approvalChannel(socketPath,publishRequestSchema);
}
export const OWNER_ATTACHMENT_APPROVAL_SOCKET='/run/mail-owner-attachment-approval.sock';
export function createOwnerAttachmentApprovalClient(){
  return approvalChannel(OWNER_ATTACHMENT_APPROVAL_SOCKET,attachmentApprovalRequest);
}
