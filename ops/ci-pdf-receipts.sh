#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# CI only: verify persistence and filesystem permissions as separate Linux UIDs.
set -Eeuo pipefail
umask 077
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(id -u)" != 0
test "$(id -u nobody)" != "$(id -u)"
test "$(id -g nobody)" != "$(id -g)"
NODE="$(readlink -f "$(command -v node)")"
[[ "$NODE" = /opt/hostedtoolcache/*/bin/node ]]
cd "$(git rev-parse --show-toplevel)"
STAGE="$(sudo mktemp -d /run/mail-pdf-receipts-ci.XXXXXXXX)"
[[ "$STAGE" =~ ^/run/mail-pdf-receipts-ci\.[a-zA-Z0-9]+$ ]]
trap 'sudo rm -rf -- "$STAGE"' EXIT
sudo chmod 0755 "$STAGE"
sudo install -d -m 0755 "$STAGE/src" "$STAGE/node_modules"
for f in package.json src/pdf-pilot-receipts.ts src/pdf-pilot-protocol.ts src/chatgpt-pdf-download.ts src/pdf-reply-collector.ts src/reviewed-send.ts src/outbox.ts;do
  git ls-files --error-unmatch "$f" >/dev/null
  sudo install -m 0644 "$f" "$STAGE/$f"
done
test -d node_modules/zod && test ! -L node_modules/zod
test -z "$(find node_modules/zod -type l -print -quit)"
sudo cp -a node_modules/zod "$STAGE/node_modules/"
sudo chown -R root:root "$STAGE"
sudo find "$STAGE" -type d -exec chmod 0755 {} +
sudo find "$STAGE" -type f -exec chmod 0644 {} +
sudo install -d -o nobody -g "$(id -g)" -m 2710 "$STAGE/receipts"
test "$(stat -c '%u:%g:%a' "$STAGE/receipts")" = "$(id -u nobody):$(id -g):2710"
cat <<'JS' | sudo tee "$STAGE/owner.mjs" >/dev/null
import assert from 'node:assert/strict';
import {createPdfReceiptWriter} from './src/pdf-pilot-receipts.ts';
const [dir,phase]=process.argv.slice(2),id='a'.repeat(64),sha='b'.repeat(64);
const w=createPdfReceiptWriter(dir);
if(phase==='prepare'){
  w.create(id,sha,Date.now()+60000);
  assert.throws(()=>w.create(id,sha,Date.now()+60000));
  assert.throws(()=>w.transition(id,'verified',{}));
  w.transition(id,'started');
}else if(phase==='finish'){
  assert.throws(()=>w.transition(id,'verified',{size:42,sha256:'c'.repeat(64),mime:'application/pdf',bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false}));
  w.transition(id,'verified',{size:42,sha256:sha,mime:'application/pdf',bytesRetrieved:true,provenanceVerified:false,attachmentStored:false,approvalCreated:false,sent:false});
  assert.throws(()=>w.transition(id,'started'));
}else throw Error('phase');
JS
cat <<'JS' | sudo tee "$STAGE/gateway.mjs" >/dev/null
import assert from 'node:assert/strict';
import {readdirSync,writeFileSync,unlinkSync,readFileSync} from 'node:fs';
import {createPdfReceiptReader,createPdfReceiptWriter} from './src/pdf-pilot-receipts.ts';
const [dir,phase]=process.argv.slice(2),id='a'.repeat(64),path=dir+'/'+id+'.json';
const read=createPdfReceiptReader(dir),r=read(id);
assert.equal(r.state,phase);
assert.equal(r.integrityVerified,phase==='verified');
assert.equal(r.bytesRetrieved,phase==='verified'?true:null);
assert.equal(read('f'.repeat(64)).state,'not_found');
assert.throws(()=>read('../secret'));
assert.throws(()=>createPdfReceiptWriter(dir));
assert.throws(()=>readdirSync(dir));
assert.throws(()=>writeFileSync(path,'tamper'));
assert.throws(()=>unlinkSync(path));
assert.doesNotMatch(readFileSync(path,'utf8'),/download_url|file_id|password|token/);
if(phase==='verified'){assert.equal(r.sha256,'b'.repeat(64));assert.equal(r.size,42);}
JS
sudo chmod 0644 "$STAGE/owner.mjs" "$STAGE/gateway.mjs"
sudo -u nobody -- "$NODE" "$STAGE/owner.mjs" "$STAGE/receipts" prepare
"$NODE" "$STAGE/gateway.mjs" "$STAGE/receipts" started
# Restart both processes, no shared memory; persisted state must still be readable.
sudo -u nobody -- "$NODE" "$STAGE/owner.mjs" "$STAGE/receipts" finish
"$NODE" "$STAGE/gateway.mjs" "$STAGE/receipts" verified
echo PDF_RECEIPTS_PERSISTENT_CROSS_UID_READ_ONLY_OK
