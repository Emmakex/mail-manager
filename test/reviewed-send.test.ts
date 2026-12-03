// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { buildMail } from '../src/send.ts';
import { Outbox,executeApproved } from '../src/outbox.ts';
import { approvedPresentation,htmlBody,sha256,reviewedSchema } from '../src/reviewed-send.ts';
const input={brand:'iaempleado' as const,leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Synthetic review',body:'Hello <script>& test\n\nSignature',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'};
const from='sender@example.invalid';
test('reviewed presentation binds draft and PDF bytes; escapes body',()=>{
  const box=new Outbox(':memory:');
  try{
    const d=box.draft(box.prepare(input,from).id),pdf=Buffer.from('%PDF-1.4\nfixture');
    const a={id:d.id,digest:d.digest,expiresAt:2000,format:'html-v1',attachment:{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)}};
    const p=approvedPresentation(a,d,()=>pdf,1000);
    assert.deepEqual(p.attachment?.content,pdf);
    assert.match(p.html,/&lt;script&gt;&amp;/);
    assert.doesNotMatch(p.html,/<script>/);
    assert.throws(()=>approvedPresentation(a,d,()=>Buffer.from('%PDF-1.4\nchanged'),1000));
    assert.throws(()=>approvedPresentation({...a,digest:'0'.repeat(64)},d,()=>pdf,1000));
    assert.throws(()=>approvedPresentation(a,d,()=>pdf,2000));
    assert.throws(()=>reviewedSchema.parse({...a,attachment:{...a.attachment,filename:'../unsafe.pdf'}}));
    assert.throws(()=>reviewedSchema.parse({...a,attachment:{...a.attachment,url:'https://example.invalid'}}));
    assert.equal(htmlBody(d.body),p.html);
  }finally{box.close();}
});
test('failed presentation verification precedes claim; approved transport only once',async()=>{
  const box=new Outbox(':memory:');let sends=0;
  try{
    const d=box.draft(box.prepare(input,from).id);
    const a={id:d.id,digest:d.digest,expiresAt:Date.now()+60000,format:'html-v1'};
    await assert.rejects(executeApproved(box,d.id,d.digest,{enabled:true,verify:()=>{approvedPresentation({...a,format:'bad'},d,()=>Buffer.alloc(0));},send:async()=>{sends++;return true;}}));
    assert.equal(box.receipt(d.id).status,'prepared');
    const opts={enabled:true,verify:()=>{approvedPresentation(a,d,()=>{throw Error('No PDF requested');});},send:async()=>{sends++;return true;}};
    assert.equal((await executeApproved(box,d.id,d.digest,opts)).status,'accepted');
    await assert.rejects(executeApproved(box,d.id,d.digest,opts));
    assert.equal(sends,1);
  }finally{box.close();}
});

test('offline MIME contains the reviewed PDF, HTML and equivalent text',async()=>{
  const box=new Outbox(':memory:');
  const transport=nodemailer.createTransport({streamTransport:true,buffer:true,newline:'unix',disableFileAccess:true,disableUrlAccess:true});
  try{
    const draft=box.draft(box.prepare(input,from).id);
    const pdf=Buffer.from('%PDF-1.4\nreviewed fixture');
    const approval={id:draft.id,digest:draft.digest,expiresAt:Date.now()+60000,format:'html-v1',attachment:{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)}};
    const presentation=approvedPresentation(approval,draft,()=>pdf);
    const opts=buildMail(draft,'<synthetic@example.invalid>',presentation);
    assert.deepEqual(opts.envelope,{from,to:[input.to]});
    assert.equal(opts.text,draft.body);
    const mime=(await transport.sendMail(opts)).message.toString();
    assert.match(mime,/Content-Type: text\/plain/i);
    assert.match(mime,/Content-Type: text\/html/i);
    assert.match(mime,/Content-Type: application\/pdf/i);
    assert.match(mime,/filename=profile\.pdf/i);
    assert.ok(mime.includes(pdf.toString('base64')));
    assert.match(mime,/Message-ID: <synthetic@example\.invalid>/i);
  }finally{transport.close();box.close();}
});
