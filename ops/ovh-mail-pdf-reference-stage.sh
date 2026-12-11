#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Stage and test only; never install files, restart a service or use live tokens.
set -Eeuo pipefail
umask 077
export LC_ALL=C
test "$(id -u)" != 0
test "$#" = 1
REF="$1"
[[ "$REF" =~ ^[a-f0-9]{40}$ ]]
BASE=249c1e47b7d1b8065a99aeb7a451fe4aae6a9e2e
GATEWAY_BASE=761c76f38eaf32faa8e648cada8f1d4b87cadce7
UNIT=mail-manager-oauth-gateway.service
DEST=/opt/mail-manager-oauth/current
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
sudo -v
PID="$(systemctl show "$UNIT" -p MainPID --value)"
[[ "$PID" =~ ^[1-9][0-9]*$ ]]
systemctl is-active --quiet "$UNIT"
test "$(systemctl show "$UNIT" -p WorkingDirectory --value)" = "$DEST"
git show "$BASE:src/oauth-status-lab.ts" > "$WORK/old-status.ts"
git show "$GATEWAY_BASE:src/oauth-gateway.ts" > "$WORK/old-gateway.ts"
if ! sudo cmp -s "$WORK/old-status.ts" "$DEST/src/oauth-status-lab.ts";then
  echo INSTALLED_STATUS_BASE_MISMATCH
  sudo sha256sum "$DEST/src/oauth-status-lab.ts"
  exit 1
fi
sudo cmp -s "$WORK/old-gateway.ts" "$DEST/src/oauth-gateway.ts"
echo EXACT_INSTALLED_BASE_MATCH
sudo test ! -e "$DEST/src/pdf-reference-only.ts"
sudo test ! -L "$DEST/src/pdf-reference-only.ts"
mkdir "$WORK/stage"
git archive "$REF" src package.json test/oauth-status-lab.test.ts test/oauth-prepare-scope.test.ts | tar -xf - -C "$WORK/stage"
python3 - "$WORK/old-status.ts" "$WORK/stage/src/oauth-status-lab.ts" <<'PY'
import sys
from pathlib import Path
s=Path(sys.argv[1]).read_text()
def replace(a,b):
    global s
    assert s.count(a)==1
    s=s.replace(a,b)
replace("export function makeStatusLab(", "import {registerPdfReference} from './pdf-reference-only.ts';\n\nexport function makeStatusLab(")
replace("prepare?:CrmPrepare){","prepare?:CrmPrepare,pdfReference=false){")
replace("    if(reads)registerMailboxReads", "    if(pdfReference)registerPdfReference(mcp);\n    if(reads)registerMailboxReads")
Path(sys.argv[2]).write_text(s)
PY
# Intentionally remove the entire PDF download implementation from the test stage.
for f in pdf-reference-tool.ts pdf-digest-protocol.ts chatgpt-pdf-download.ts pdf-digest-client.ts;do
  rm -- "$WORK/stage/src/$f"
done
test -d "$DEST/node_modules"
ln -s "$DEST/node_modules" "$WORK/stage/node_modules"
# Compare the relative runtime import graph to installed sources, except the three
# intentionally staged modules. No production config or credential files copied.
python3 - "$WORK/stage/src" > "$WORK/imports" <<'PY'
import re,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve()
seen=set()
def visit(name):
    if name in seen:return
    seen.add(name)
    p=root/name
    text=p.read_text()
    for target in re.findall(r"(?:from\s*|import\s*\(\s*|import\s*)['\"](\./[^'\"]+\.ts)['\"]",text):
        resolved=(p.parent/target).resolve()
        visit(str(resolved.relative_to(root)))
visit("oauth-gateway.ts")
for name in sorted(seen-{"oauth-gateway.ts","oauth-status-lab.ts","pdf-reference-only.ts"}):
    print(name)
PY
while IFS= read -r f;do
  if ! sudo cmp -s "$WORK/stage/src/$f" "$DEST/src/$f";then
    echo "RUNTIME_DEPENDENCY_MISMATCH $f"
    exit 1
  fi
done < "$WORK/imports"
echo RUNTIME_IMPORTS_MATCH
cd "$WORK/stage"
for f in oauth-gateway.ts oauth-status-lab.ts pdf-reference-only.ts;do
  /usr/bin/node --input-type=module -e '
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
process.stdout.write(stripTypeScriptTypes(readFileSync(process.argv[1],"utf8"),{mode:"strip"}));
' "src/$f" | /usr/bin/node --input-type=module --check
done
# Synthetic grants only. Loopback SDK tests; no production broker or issuer.
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$WORK" \
  /usr/bin/node --test \
  --test-name-pattern='resource policy|introspection uses|real loopback|opt-in PDF reference|draft permission|authenticated separate' \
  test/oauth-status-lab.test.ts test/oauth-prepare-scope.test.ts
echo REFERENCE_ONLY_TESTS_OK
echo CANDIDATE_SHA256
sha256sum src/oauth-gateway.ts src/oauth-status-lab.ts src/pdf-reference-only.ts
test "$(systemctl show "$UNIT" -p MainPID --value)" = "$PID"
systemctl is-active --quiet "$UNIT"
echo GATEWAY_UNCHANGED
echo NO_DEPLOYMENT_NO_DOWNLOAD_NO_EMAIL
