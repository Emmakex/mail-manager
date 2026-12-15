// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Dedicated non-root dispatch worker; invoked only by authenticated Unix peer.
// No remote MCP tool or arbitrary SMTP/mailbox/path parameters.
import {readFileSync} from 'node:fs';
import {readSystemdDispatchKey} from '../src/owner-credential.ts';
import {parseDispatchProfile,assertDispatchProfile,reserveCommercialDispatch} from '../src/owner-dispatch-profile.ts';
import {join} from 'node:path';
import {loadConfig,selectMailbox} from '../src/config.ts';
import {Outbox} from '../src/outbox.ts';
import {executeOwnerDispatch,ownerDispatchReceiptSchema,verifyOwnerDispatch} from '../src/owner-reviewed-dispatch.ts';
import {checkReviewDirectory,readRootFile,REVIEW_DIR,MAX_PDF} from '../src/reviewed-send.ts';
import {sendOne} from '../src/send.ts';
const deny=()=>Error('Dispatch not confirmed; inspect exact receipt.');
async function main(){
  if(!process.getuid?.()||process.argv.length!==2||process.env.MAIL_OWNER_DISPATCH_ENABLED!=='1'||
    process.env.MAIL_MANAGER_CONFIG!=='/etc/mail-manager/mailboxes.json'||process.env.MAIL_MANAGER_OUTBOX!=='/var/lib/mail-manager/outbox.sqlite')throw deny();
  const creds=process.env.CREDENTIALS_DIRECTORY;
  if(!creds||!/^\/run\/credentials\/mail-owner-dispatch@[^/]+\.service$/.test(creds))throw deny();
  const key=readSystemdDispatchKey(join(creds,'dispatch.key'),process.getuid!());
  try{
    const bytes=readFileSync(0);
    if(bytes.length<1||bytes.length>4096)throw deny();
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));bytes.fill(0);
    const config=loadConfig(process.env.MAIL_MANAGER_CONFIG),box=new Outbox('/var/lib/mail-manager/outbox.sqlite');
    try{
      checkReviewDirectory();
      const profile=parseDispatchProfile(process.env);
      const grant=verifyOwnerDispatch(raw,key);
      const draft=box.draft(grant.manifest.id);
      if(draft.thread&&(profile.kind!=='commercial-reviewed'||process.env.MAIL_OWNER_REPLY_DISPATCH_ENABLED!=='1'||grant.manifest.attachment))throw deny();
      const account=selectMailbox(config,draft.brand);
      assertDispatchProfile(profile,draft,grant.manifest,account.mailbox.address,Object.values(config.mailboxes).map(m=>m.address));
      const receipt=await executeOwnerDispatch(box,raw,key,{
        assertSender(d){if(selectMailbox(config,d.brand).mailbox.address!==d.from)throw deny();},
        readManifest(id){return JSON.parse(readRootFile(REVIEW_DIR+'/'+id+'.json',4096).toString('utf8'));},
        readPdf(id){return readRootFile(REVIEW_DIR+'/'+id+'.pdf',MAX_PDF);},
        reserve:profile.kind==='commercial-reviewed'?(d,m)=>reserveCommercialDispatch(box,d,m):undefined,
        send(d,messageId,presentation){
          const a=selectMailbox(config,d.brand);
          if(a.mailbox.address!==d.from)throw deny();
          return sendOne(a.mailbox,a.password,d,messageId,presentation);
        }
      },true);
      process.stdout.write(JSON.stringify(ownerDispatchReceiptSchema.parse(receipt)));
    }finally{box.close();}
  }finally{key.fill(0);}
}
try{await main();}catch{console.error('OWNER_DISPATCH_NOT_CONFIRMED');process.exitCode=1;}
