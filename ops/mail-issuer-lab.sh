#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Disposable GitHub-hosted CI only. No live server, credentials or email.
set -Eeuo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
umask 077
WORK="$(mktemp -d)"
NAME="mail-issuer-lab-$(python3 -c 'import secrets; print(secrets.token_hex(8))')"
GATEWAY_PID=""
cleanup() {
  if [ -n "$GATEWAY_PID" ]; then kill "$GATEWAY_PID" 2>/dev/null || true; wait "$GATEWAY_PID" 2>/dev/null || true; fi
  docker rm -fv "$NAME" >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT
export LAB_DIR="$WORK"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost' \
  -keyout "$WORK/tls.key" -out "$WORK/tls.crt" >/dev/null 2>&1
python3 ops/mail-issuer-lab.py prepare
# Only generated disposable test fixtures are readable by the container UID.
chmod 755 "$WORK"
chmod 644 "$WORK/tls.key" "$WORK/tls.crt" "$WORK/fixture/mail-manager-realm.json"
docker pull quay.io/keycloak/keycloak:26.8.2 >/dev/null
IMAGE="$(docker image inspect --format '{{index .RepoDigests 0}}' quay.io/keycloak/keycloak:26.8.2)"
[[ "$IMAGE" =~ ^quay\.io/keycloak/keycloak@sha256:[0-9a-f]{64}$ ]]
printf 'MAIL_LAB_TESTED_IMAGE=%s\n' "$IMAGE"
docker run -d --name "$NAME" -p 127.0.0.1:18445:8443 \
  -v "$WORK/fixture/mail-manager-realm.json:/opt/keycloak/data/import/mail-manager-realm.json:ro" \
  -v "$WORK/tls.crt:/lab/tls.crt:ro" -v "$WORK/tls.key:/lab/tls.key:ro" \
  "$IMAGE" start-dev --import-realm --features=resource-indicators \
  --hostname=https://localhost:18445 --https-certificate-file=/lab/tls.crt --https-certificate-key-file=/lab/tls.key >/dev/null
READY=0
for i in $(seq 1 90); do
  if curl --silent --fail --max-time 2 --cacert "$WORK/tls.crt" 'https://localhost:18445/realms/mail-manager/.well-known/openid-configuration' >/dev/null; then READY=1; break; fi
  sleep 2
done
test "$READY" = 1 || { echo 'Disposable issuer failed readiness'; exit 1; }
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify
node src/oauth-gateway.ts "$WORK/fixture" "$WORK/tls.crt" &
GATEWAY_PID=$!
READY=0
for i in $(seq 1 30); do
  if curl -fsS --max-time 2 -H 'Host: mail.example.invalid' http://127.0.0.1:18082/.well-known/oauth-protected-resource/mcp/mail-manager >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done
test "$READY" = 1 || { echo 'Mail gateway failed readiness'; exit 1; }
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py gateway
