// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Dedicated unprivileged private-bridge portal. No SMTP access or CRM write credentials.
import {DatabaseSync} from 'node:sqlite';
import {createPrivateKey} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import * as z from 'zod/v4';
import {OwnerReviewController} from '../src/owner-review-controller.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {OwnerReviewAdapter} from '../src/owner-review-adapter.ts';
import {OwnerCatalog} from '../src/owner-review-catalog.ts';
import {OwnerBrowserLogin} from '../src/owner-review-login.ts';
import {ownerHelper} from '../src/owner-portal-helper.ts';
import {ownerPortal} from '../src/owner-review-http.ts';

function main(){
 if(process.getuid?.()===0||process.argv.length!==2)throw Error('Dedicated unprivileged portal required');
 const dir=process.env.CREDENTIALS_DIRECTORY;
 if(!dir||!/^\/run\/credentials\/[A-Za-z0-9_.@-]+$/.test(dir))throw Error('Systemd credentials required');
 function credential(name:string,limit:number){
  const path=dir+'/'+name,s=statSync(path);
  if(!s.isFile()||s.size<1||s.size>limit)throw Error('Invalid credential size');
  const bytes=readFileSync(path);if(bytes.length!==s.size||bytes.length>limit)throw Error('Credential changed');
  return bytes;
 }
 const oauth=z.strictObject({client_id:z.string().regex(/^[A-Za-z0-9_-]{1,200}\.apps\.googleusercontent\.com$/),
  client_secret:z.string().min(1).max(512),redirect_uri:z.url(),owner_subject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)})
  .parse(JSON.parse(credential('oauth.json',8192).toString('utf8')));
 const network=z.strictObject({host:z.ipv4(),peer:z.ipv4()}).parse(JSON.parse(credential('network.json',4096).toString('utf8')));
 const privateIp=(ip:string)=>ip.startsWith('10.')||ip.startsWith('192.168.')||/^172\.(1[6-9]|2\d|3[01])\./.test(ip);
 if(!privateIp(network.host)||!privateIp(network.peer)||network.host===network.peer)throw Error('Explicit private proxy addresses required');
 const callback=new URL(oauth.redirect_uri),origin=callback.origin;
 if(callback.protocol!=='https:'||oauth.redirect_uri!==origin+'/auth/google/callback')throw Error('Invalid callback');
 const signingKey=createPrivateKey(credential('signing.pem',4096));
 const outbox=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true});
 const controller=new OwnerReviewController({origin,expectedOwner:oauth.owner_subject,signingKey,outbox});
 const sessions=new OwnerSessions(oauth.owner_subject,id=>controller.revoke(id));
 const login=new OwnerBrowserLogin({origin,clientId:oauth.client_id,exchange:async request=>
  JSON.parse((await ownerHelper('login',request,dir)).toString('utf8'))});
 const catalog=new OwnerCatalog(outbox,JSON.parse(credential('catalog.json',65536).toString('utf8')),ref=>ownerHelper('pdf',ref,dir));
 const adapter=new OwnerReviewAdapter(controller,sessions);
 const server=ownerPortal({origin,login,sessions,catalog,adapter,peer:network.peer});
 server.on('error',()=>{console.error('Private portal listener failed');process.exitCode=1;outbox.close();});
 // Fixed port on the explicit private bridge; never wildcard or public bind.
 server.listen(18866,network.host,()=>console.log('Private owner portal listening on restricted bridge; no SMTP capability.'));
 for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{server.close(()=>outbox.close());});
}
try{main();}catch{console.error('Private portal configuration invalid; no service enabled.');process.exitCode=1;}
