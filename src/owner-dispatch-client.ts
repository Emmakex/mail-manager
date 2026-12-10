// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Fixed private Unix transport; never a public MCP tool, never a retry.
import {createConnection} from 'node:net';
import {lstatSync} from 'node:fs';
import * as z from 'zod/v4';
import {ownerDispatchReceiptSchema,type OwnerDispatchEnvelope} from './owner-reviewed-dispatch.ts';
export const OWNER_DISPATCH_SOCKET='/run/mail-owner-dispatch.sock';
const LIMIT=4096,deny=()=>Error('Send not confirmed; inspect exact persistent receipt.');
export function createOwnerDispatchClient(){
  return async(grant:OwnerDispatchEnvelope)=>{
    const s=lstatSync(OWNER_DISPATCH_SOCKET);
    if(!s.isSocket()||s.uid!==0||s.gid!==process.getgid?.()||(s.mode&0o7777)!==0o660)throw deny();
    const body=Buffer.from(JSON.stringify(grant));
    if(!body.length||body.length>LIMIT)throw deny();
    const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
    const frame=Buffer.concat([header,body]);body.fill(0);
    return await new Promise<z.infer<typeof ownerDispatchReceiptSchema>>((resolve,reject)=>{
      const conn=createConnection({path:OWNER_DISPATCH_SOCKET,allowHalfOpen:true});
      const parts:Buffer[]=[];let total=0,done=false;
      const finish=()=>{done=true;clearTimeout(timer);conn.destroy();frame.fill(0);for(const b of parts)b.fill(0);};
      const fail=()=>{if(!done){finish();reject(deny());}};
      const timer=setTimeout(fail,60000);
      conn.on('error',fail);conn.on('close',fail);
      conn.on('connect',()=>conn.end(frame));
      conn.on('data',part=>{if(done)return;total+=part.length;if(total>LIMIT+4){fail();return;}parts.push(part);});
      conn.on('end',()=>{
        if(done)return;
        const raw=Buffer.concat(parts,total);
        try{
          if(raw.length<5||raw.readUInt32BE(0)!==raw.length-4)throw deny();
          const response=z.strictObject({ok:z.literal(true),result:ownerDispatchReceiptSchema}).parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(4))));
          if(response.result.id!==grant.grant.manifest.id)throw deny();
          finish();resolve(response.result);
        }catch{fail();}finally{raw.fill(0);}
      });
    });
  };
}
