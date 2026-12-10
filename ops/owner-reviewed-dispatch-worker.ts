// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Dedicated non-root dispatch worker; invoked only by authenticated Unix peer.
// No remote MCP tool or arbitrary SMTP/mailbox/path parameters.
import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs';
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
  const fd=openSync(join(creds,'dispatch.key'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let key:Buffer;
  try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.size!==32||(s.mode&0o077)!==0||s.nlink!==1)throw deny();
    key=readFileSync(fd);if(key.length!==32){key.fill(0);throw deny();}
  }finally{closeSync(fd);}
  try{
    const bytes=readFileSync(0);
    if(bytes.length<1||bytes.length>4096)throw deny();
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));bytes.fill(0);
    const config=loadConfig(process.env.MAIL_MANAGER_CONFIG),box=new Outbox('/var/lib/mail-manager/outbox.sqlite');
    try{
      checkReviewDirectory();
      // First live release is deliberately restricted to the owner's own
      // mailbox, one exact prepared UUID/digest supplied by root at install.
      // No production commercial recipient is permitted in this pilot.
      const id=process.env.MAIL_OWNER_DISPATCH_PILOT_ID,digest=process.env.MAIL_OWNER_DISPATCH_PILOT_DIGEST;
      if(!id||!digest||!/^[a-f0-9]{64}$/.test(digest))throw deny();
      const grant=verifyOwnerDispatch(raw,key);
      const pilot=box.draft(id);
      const account=selectMailbox(config,pilot.brand);
      if(grant.manifest.id!==id||grant.manifest.digest!==digest||pilot.digest!==digest||
        pilot.from!==account.mailbox.address||pilot.to!==account.mailbox.address)throw deny();
      const receipt=await executeOwnerDispatch(box,raw,key,{
        assertSender(d){if(selectMailbox(config,d.brand).mailbox.address!==d.from)throw deny();},
        readManifest(id){return JSON.parse(readRootFile(REVIEW_DIR+'/'+id+'.json',4096).toString('utf8'));},
        readPdf(id){return readRootFile(REVIEW_DIR+'/'+id+'.pdf',MAX_PDF);},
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
