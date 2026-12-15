// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {createConnection} from 'node:net';
import {crmPrepareSchema,type CrmPrepare} from './crm-prepare-tool.ts';
import {replyReferenceSchema} from './reply-contract.ts';
import type {CrmReplyPrepare} from './crm-reply-tool.ts';
export const CRM_PREPARE_SOCKET='/run/mail-crm-prepare.sock';
const LIMIT=4096;
export function createCrmPrepareClient(socketPath=CRM_PREPARE_SOCKET):CrmPrepare{
  return async input=>requestPreparation(socketPath,crmPrepareSchema.parse(input));
}
export function createCrmReplyClient(socketPath=CRM_PREPARE_SOCKET):CrmReplyPrepare{
  return async input=>requestPreparation(socketPath,replyReferenceSchema.parse(input));
}
async function requestPreparation(socketPath:string,input:unknown){
    const data=Buffer.from(JSON.stringify(input));
    if(data.length>LIMIT)throw Error('request limit');
    return await new Promise((ok,fail)=>{
      const conn=createConnection({path:socketPath,allowHalfOpen:true});
      const header=Buffer.alloc(4);header.writeUInt32BE(data.length);
      const parts:Buffer[]=[];let size=0;
      const timer=setTimeout(()=>conn.destroy(Error('reservation timeout')),48000);
      conn.on('error',fail);conn.on('close',()=>{clearTimeout(timer);fail(Error('reservation not confirmed'));});
      conn.on('connect',()=>conn.end(Buffer.concat([header,data])));
      conn.on('data',part=>{size+=part.length;if(size>LIMIT+4){conn.destroy(Error('response limit'));return;}parts.push(part);});
      conn.on('end',()=>{
        try{
          const frame=Buffer.concat(parts);
          if(frame.length<5||frame.readUInt32BE(0)!==frame.length-4)throw Error('invalid frame');
          const result=JSON.parse(frame.subarray(4).toString('utf8'));
          if(result?.ok!==true||Object.keys(result).length!==2||!('result' in result))throw Error('reservation not confirmed');
          ok(result.result);
        }catch(e){fail(e);}finally{conn.destroy();}
      });
    });
}
