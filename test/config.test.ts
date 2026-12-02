// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBrand,parseConfig,selectMailbox,listGroups,loadConfig } from '../src/config.ts';

const fixture = {address:'mail@example.invalid',passwordEnv:'MAIL_MANAGER_FLIPARAS_PASSWORD',
  imapHost:'imap.example.invalid',imapPort:993,smtpHost:'smtp.example.invalid',smtpPort:465};
test('shared brand routing and dedicated groups',()=>{
  for(const name of ['emmake','escenora','gslhub','eduardoyauriluna']) assert.equal(resolveBrand(name),'emmake');
  for(const name of ['fliparas','iaempleado','kairoseth']) assert.equal(resolveBrand(name),name);
});
test('unapproved brand and inherited keys rejected',()=>{
  for(const name of ['voice-assistants','__proto__','constructor','toString','unknown']) assert.throws(()=>resolveBrand(name));
});
test('no silent fallback between dedicated groups or to Gmail',()=>{
  const cfg=parseConfig({mailboxes:{fliparas:fixture}});
  assert.throws(()=>selectMailbox(cfg,'kairoseth',{MAIL_MANAGER_FLIPARAS_PASSWORD:'synthetic'}));
  assert.equal(selectMailbox(cfg,'fliparas',{MAIL_MANAGER_FLIPARAS_PASSWORD:'synthetic'}).group,'fliparas');
  for(const brand of ['emmake','escenora','gslhub','eduardoyauriluna']) assert.throws(()=>selectMailbox(cfg,brand,{MAIL_MANAGER_FLIPARAS_PASSWORD:'synthetic'}),/external Gmail/);
});
test('missing credentials and invalid TLS ports blocked',()=>{
  const cfg=parseConfig({mailboxes:{fliparas:fixture}});
  assert.throws(()=>selectMailbox(cfg,'fliparas',{}),/credentials unavailable/);
  assert.throws(()=>parseConfig({mailboxes:{fliparas:{...fixture,imapPort:143}}}));
  assert.throws(()=>parseConfig({mailboxes:{fliparas:{...fixture,smtpPort:25}}}));
});
test('invalid inputs do not expose secrets',()=>{
  assert.throws(()=>parseConfig({mailboxes:{fliparas:{...fixture,password:'PRIVATE'}}}),{message:'Invalid mailbox configuration'});
  const data=JSON.stringify(listGroups(parseConfig({mailboxes:{fliparas:fixture}}),{MAIL_MANAGER_FLIPARAS_PASSWORD:'PRIVATE'}));
  assert.ok(!data.includes('PRIVATE'));assert.ok(!data.includes('example.invalid'));
});
test('duplicate address or credential reference rejected',()=>{
  assert.throws(()=>parseConfig({mailboxes:{fliparas:fixture,kairoseth:fixture}}));
});
test('config fails closed with unsafe permissions',()=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-manager-'));
  try {
    const path=join(dir,'config.json');
    writeFileSync(path,JSON.stringify({mailboxes:{fliparas:fixture}}),{mode:0o600});
    assert.equal(loadConfig(path).mailboxes.fliparas?.address,fixture.address);
    chmodSync(path,0o644);
    assert.throws(()=>loadConfig(path));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('empty configuration is disabled by default',()=>{
  assert.equal(listGroups(loadConfig(undefined),{}).filter(x=>x.configured).length,0);
});
test('Emmake uses external Gmail, never a locally configured SMTP account',()=>{
  assert.throws(()=>parseConfig({mailboxes:{emmake:fixture}}));
  const groups=listGroups(parseConfig({mailboxes:{fliparas:fixture}}),{MAIL_MANAGER_FLIPARAS_PASSWORD:'synthetic'});
  assert.equal(groups.find(x=>x.group==='emmake')?.transport,'external-gmail');
  assert.equal(groups.find(x=>x.group==='emmake')?.status,'external-connection-not-checked-here');
  assert.equal(groups.find(x=>x.group==='fliparas')?.status,'ready-for-probe');
  assert.equal(groups.find(x=>x.group==='kairoseth')?.status,'not-configured');
});
