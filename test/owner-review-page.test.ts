// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {makeDraft} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
import {reviewPage} from '../src/owner-review-page.ts';
function fixture(){
  const draft=makeDraft({brand:'kairoseth',leadId:'LEAD-9999',
    to:'recipient@example.invalid',subject:'Synthetic review',
    body:'Hello <script>alert("test")</script> & goodbye',
    basis:'Explicit test invitation <img src=x>',
    evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const pdf=Buffer.from('%PDF-1.4\nsynthetic test fixture\n%%EOF');
  const attachment={filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)};
  const challenge={reviewId:randomUUID(),csrf:randomBytes(32).toString('base64url')};
  return {draft,pdf,attachment,challenge};
}
test('exact review page includes message, PDF metadata, bound action and explicit confirmation',()=>{
  const f=fixture(),{html,headers}=reviewPage(f.draft,f.attachment,f.pdf,f.challenge);
  for(const value of [f.draft.to,f.draft.from,f.draft.subject,f.draft.leadId,
    f.attachment.filename,f.attachment.sha256,f.challenge.csrf,
    '/review/'+f.challenge.reviewId+'/document',
    '/review/'+f.challenge.reviewId+'/approve',
    '/review/'+f.challenge.reviewId+'/reject']) assert.ok(html.includes(value));
  assert.match(html,/name="confirm" type="checkbox" value="yes" required/);
  assert.match(html,/method="post"/);
  assert.match(html,/lang="es"/);
  assert.equal(headers['Cache-Control'],'no-store, private');
  assert.match(headers['Content-Security-Policy'],/frame-ancestors 'none'/);
  assert.match(headers['Content-Security-Policy'],/form-action 'self'/);
  assert.equal(headers['X-Content-Type-Options'],'nosniff');
});
test('untrusted text is escaped and no active PDF or script is embedded',()=>{
  const f=fixture(),{html}=reviewPage(f.draft,f.attachment,f.pdf,f.challenge);
  assert.ok(html.includes('&lt;script&gt;alert(&quot;test&quot;)&lt;/script&gt; &amp; goodbye'));
  assert.ok(html.includes('&lt;img src=x&gt;'));
  assert.doesNotMatch(html,/<script[\s>]|<img[\s>]|<iframe[\s>]|<object[\s>]|<embed[\s>]/i);
  assert.doesNotMatch(html,/href="https?:/);
});
test('rejects invalid challenge, unsafe attachment name and changed PDF',()=>{
  const f=fixture();
  assert.throws(()=>reviewPage(f.draft,f.attachment,f.pdf,{...f.challenge,reviewId:'../approve'}));
  assert.throws(()=>reviewPage(f.draft,f.attachment,f.pdf,{...f.challenge,csrf:'short'}));
  assert.throws(()=>reviewPage(f.draft,{...f.attachment,filename:'../unsafe.pdf'},f.pdf,f.challenge));
  assert.throws(()=>reviewPage(f.draft,f.attachment,Buffer.from('%PDF-1.4 changed'),f.challenge));
});

test('no-attachment review accurately states absence and omits the download action',()=>{
 const f=fixture();const {html}=reviewPage(f.draft,null,Buffer.alloc(0),f.challenge);
 assert.match(html,/Sin adjuntos/);assert.doesNotMatch(html,/Descargar PDF/);
 assert.match(html,/name="confirm" type="checkbox" value="yes" required/);
 assert.throws(()=>reviewPage(f.draft,null,f.pdf,f.challenge),/Unexpected attachment/);
});
