// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {configuredOwnerOrigin} from '../src/owner-review-session.ts';

test('owner origin exact allowlist',()=>{
  assert.equal(configuredOwnerOrigin(undefined),'https://mail-mcp.kairoseth.com');
  assert.equal(configuredOwnerOrigin('https://mail-private.kairoseth.com'),'https://mail-private.kairoseth.com');
  for(const value of ['',null,'http://mail-private.kairoseth.com','https://mail-private.kairoseth.com/','https://mail-private.kairoseth.com:443','https://evil.invalid']){
    assert.throws(()=>configuredOwnerOrigin(value));
  }
});
test('private mode rejects legacy POST origin and preserves strict cookies',()=>{
  const moduleUrl=new URL('../src/owner-review-session.ts',import.meta.url).href;
  const code=`import assert from 'node:assert/strict';
import {OWNER_ORIGIN,ownerPostAllowed,ownerCookie} from ${JSON.stringify(moduleUrl)};
assert.equal(OWNER_ORIGIN,'https://mail-private.kairoseth.com');
assert.equal(ownerPostAllowed(OWNER_ORIGIN,'application/x-www-form-urlencoded'),true);
assert.equal(ownerPostAllowed('https://mail-mcp.kairoseth.com','application/x-www-form-urlencoded'),false);
assert.equal(ownerPostAllowed(OWNER_ORIGIN,'application/json'),false);
const cookie=ownerCookie('a'.repeat(64));
assert.ok(cookie.includes('Secure; HttpOnly; SameSite=Strict'));
assert.ok(!cookie.includes('Domain='));`;
  const run=spawnSync(process.execPath,['--input-type=module','-e',code],{env:{...process.env,MAIL_OWNER_ORIGIN:'https://mail-private.kairoseth.com'},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});
