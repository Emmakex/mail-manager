// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// One-shot private broker process. No HTTP, no SMTP, no caller-selected paths.
// Intended for a future separately authenticated local service; do not expose via MCP.
import {DatabaseSync} from 'node:sqlite';
import {createPublicKey} from 'node:crypto';
import * as z from 'zod/v4';
import {checkReviewDirectory,readRootFile} from '../src/reviewed-send.ts';
import {decodeBrokerRequest,MAX_BROKER_INPUT} from '../src/owner-review-wire.ts';
import {OwnerReviewLedger} from '../src/owner-review-ledger.ts';
import {stageOwnerGrant} from '../src/owner-review-broker.ts';
import {publishOwnerReview,publishOwnerDispatchReceipt} from '../src/owner-review-publish.ts';

const configSchema=z.strictObject({ownerSubject:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),publicKeyPem:z.string().min(1).max(2048)});

async function main(){
  if(process.getuid?.()!==0||process.argv.length!==2)throw Error('Private root broker only');
  process.umask(0o077);
  checkReviewDirectory('/etc/mail-manager');
  const state=checkReviewDirectory('/var/lib/mail-manager-owner');
  if((state.mode&0o077)!==0)throw Error('Private broker state directory required');
  const c=configSchema.parse(JSON.parse(readRootFile('/etc/mail-manager/owner-review.json',4096).toString('utf8')));
  const publicKey=createPublicKey(c.publicKeyPem);
  if(publicKey.asymmetricKeyType!=='ed25519')throw Error('Wrong verification key');
  const chunks:Buffer[]=[];let total=0;
  for await(const raw of process.stdin){
    const chunk=Buffer.isBuffer(raw)?raw:Buffer.from(raw);
    total+=chunk.length;
    if(total>MAX_BROKER_INPUT)throw Error('Request too large');
    chunks.push(chunk);
  }
  const input=decodeBrokerRequest(Buffer.concat(chunks));
  const outbox=new DatabaseSync('/var/lib/mail-manager/outbox.sqlite',{readOnly:true});
  try{
    const ledger=new OwnerReviewLedger('/var/lib/mail-manager-owner/reviews.sqlite');
    try{
      const result=stageOwnerGrant(input.grant,input.signature,input.pdf,{outbox,ledger,publicKey,expectedOwner:c.ownerSubject,publish:(approval,bytes)=>{publishOwnerReview(approval,bytes);publishOwnerDispatchReceipt(approval);}});
      // No mail data or PDF returned; the CRM still needs its separate dispatch gates.
      console.log(JSON.stringify({state:result.state,draftId:result.draftId,draftDigest:result.draftDigest,expiresAt:result.expiresAt}));
    }finally{ledger.close();}
  }finally{outbox.close();}
}
main().catch(()=>{console.error('Owner approval not confirmed; inspect existing reservation before any retry.');process.exitCode=1;});
