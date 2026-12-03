// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Outbox} from '../src/outbox.ts';
import {checkContact,contactSchema} from '../src/contact-preflight.ts';
test('read-only exact contact preflight sees cross-brand reservation and suppression',()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-contact-check-'));
  const path=join(dir,'outbox.sqlite');
  const box=new Outbox(path);
  try{
    const input={to:'recipient@example.invalid',leadId:'LEAD-9999'};
    assert.deepEqual(checkContact(path,input),{blocked:false,reserved:false});
    const d=box.prepare({...input,brand:'kairoseth',subject:'Fixture',body:'Test only.',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
    assert.deepEqual(checkContact(path,{to:'RECIPIENT@example.invalid',leadId:'LEAD-9998'}),{blocked:false,reserved:true});
    assert.deepEqual(checkContact(path,{to:'other@example.invalid',leadId:input.leadId}),{blocked:false,reserved:true});
    box.suppress(input.to,'owner-block');
    assert.deepEqual(checkContact(path,input),{blocked:true,reserved:true});
    assert.equal(box.receipt(d.id).status,'prepared');
    assert.deepEqual(checkContact(path,{to:'other@example.invalid',leadId:'LEAD-9998'}),{blocked:false,reserved:false});
    assert.throws(()=>contactSchema.parse({...input,to:'a@example.invalid,b@example.invalid'}));
    assert.throws(()=>contactSchema.parse({...input,send:true}));
    const missing=join(dir,'missing.sqlite');
    assert.throws(()=>checkContact(missing,input));
    assert.equal(existsSync(missing),false);
  }finally{box.close();rmSync(dir,{recursive:true,force:true});}
});
