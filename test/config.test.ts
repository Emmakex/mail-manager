// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBrand,parseConfig,selectMailbox,listGroups,loadConfig } from '../src/config.ts';

const fixture = {address:'mail@example.invalid',passwordEnv:'MAIL_MANAGER_EMMAKE_PASSWORD',
  imapHost:'imap.example.invalid',imapPort:993,smtpHost:'smtp.example.invalid',smtpPort:465};
test('shared brand routing and dedicated groups',()=>{
  for(const name of ['emmake','escenora','gslhub','eduardoyauriluna']) assert.equal(resolveBrand(name),'emmake');
  for(const name of ['fliparas','iaempleado','kairoseth']) assert.equal(resolveBrand(name),name);
});
test('unapproved brand and inherited keys rejected',()=>{
  for(const name of ['voice-assistants','__proto__','constructor','toString','unknown']) assert.throws(()=>resolveBrand(name));
});
test('no silent fallback to emmake',()=>{
  const cfg=parseConfig({mailboxes:{emmake:fixture}});
  assert.throws(()=>selectMailbox(cfg,'kairoseth',{MAIL_MANAGER_EMMAKE_PASSWORD:'synthetic'}));
  assert.equal(selectMailbox(cfg,'escenora',{MAIL_MANAGER_EMMAKE_PASSWORD:'synthetic'}).group,'emmake');
});
test('missing credentials and invalid TLS ports blocked',()=>{
  const cfg=parseConfig({mailboxes:{emmake:fixture}});
  assert.throws(()=>selectMailbox(cfg,'emmake',{}));
  assert.throws(()=>parseConfig({mailboxes:{emmake:{...fixture,imapPort:143}}}));
  assert.throws(()=>parseConfig({mailboxes:{emmake:{...fixture,smtpPort:25}}}));
});
test('invalid inputs do not expose secrets',()=>{
  assert.throws(()=>parseConfig({mailboxes:{emmake:{...fixture,password:'PRIVATE'}}}),{message:'Invalid mailbox configuration'});
  const data=JSON.stringify(listGroups(parseConfig({mailboxes:{emmake:fixture}}),{MAIL_MANAGER_EMMAKE_PASSWORD:'PRIVATE'}));
  assert.ok(!data.includes('PRIVATE'));assert.ok(!data.includes('example.invalid'));
});
test('duplicate address or credential reference rejected',()=>{
  assert.throws(()=>parseConfig({mailboxes:{emmake:fixture,kairoseth:fixture}}));
});
test('config fails closed with unsafe permissions',()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-manager-'));
  try {
    const path=join(dir,'config.json');
    writeFileSync(path,JSON.stringify({mailboxes:{emmake:fixture}}),{mode:0o600});
    assert.equal(loadConfig(path).mailboxes.emmake?.address,fixture.address);
    chmodSync(path,0o644);
    assert.throws(()=>loadConfig(path));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('empty configuration is disabled by default',()=>{
  assert.equal(listGroups(loadConfig(undefined),{}).filter(x=>x.configured).length,0);
});
