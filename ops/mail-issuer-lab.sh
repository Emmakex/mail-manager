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
BRIDGE_PID=""
EDGE_NAME="$NAME-edge"
PG="$NAME-pg"
NET="$NAME-net"
VOL="$NAME-data"
cleanup() {
  docker rm -fv "$EDGE_NAME" >/dev/null 2>&1 || true
  if [ -n "$BRIDGE_PID" ]; then kill "$BRIDGE_PID" 2>/dev/null || true; wait "$BRIDGE_PID" 2>/dev/null || true; fi
  if [ -n "$GATEWAY_PID" ]; then kill "$GATEWAY_PID" 2>/dev/null || true; wait "$GATEWAY_PID" 2>/dev/null || true; fi
  docker rm -fv "$NAME" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume rm "$VOL" >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT
export LAB_DIR="$WORK"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost' \
  -keyout "$WORK/tls.key" -out "$WORK/tls.crt" >/dev/null 2>&1
python3 ops/mail-issuer-lab.py prepare
python3 ops/mail-issuer-lab.py prepare-existing
# Only generated disposable test fixtures are readable by the container UID.
chmod 755 "$WORK"
chmod 644 "$WORK/tls.key" "$WORK/tls.crt" "$WORK/fixture/mail-manager-realm.json" "$WORK/existing/mail-manager-realm.json"
docker pull quay.io/keycloak/keycloak:26.8.2 >/dev/null
IMAGE="$(docker image inspect --format '{{index .RepoDigests 0}}' quay.io/keycloak/keycloak:26.8.2)"
[[ "$IMAGE" =~ ^quay\.io/keycloak/keycloak@sha256:[0-9a-f]{64}$ ]]
printf 'MAIL_LAB_TESTED_IMAGE=%s\n' "$IMAGE"
# A private disposable PostgreSQL volume survives only the Keycloak container recreation.
docker pull postgres:17-alpine >/dev/null
PG_IMAGE="$(docker image inspect --format '{{index .RepoDigests 0}}' postgres:17-alpine)"
[[ "$PG_IMAGE" =~ ^postgres@sha256:[0-9a-f]{64}$ ]]
printf 'MAIL_LAB_POSTGRES_IMAGE=%s\n' "$PG_IMAGE"
python3 - "$WORK" <<'PY'
import pathlib,secrets,sys
root=pathlib.Path(sys.argv[1])
password=secrets.token_hex(32)
(root/"postgres.env").write_text("POSTGRES_USER=identity\nPOSTGRES_DB=identity\nPOSTGRES_PASSWORD="+password+"\n")
(root/"keycloak.env").write_text("KC_DB_PASSWORD="+password+"\nKC_BOOTSTRAP_ADMIN_USERNAME=lab-admin\nKC_BOOTSTRAP_ADMIN_PASSWORD="+secrets.token_hex(32)+"\n")
PY
docker network create "$NET" >/dev/null
docker volume create "$VOL" >/dev/null
docker run -d --name "$PG" --network "$NET" --network-alias postgres \
  --env-file "$WORK/postgres.env" -v "$VOL:/var/lib/postgresql/data" "$PG_IMAGE" >/dev/null
READY=0
for i in $(seq 1 60); do
  if docker exec "$PG" pg_isready -h 127.0.0.1 -U identity -d identity >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
test "$READY" = 1 || { echo 'Disposable database failed readiness'; exit 1; }
start_issuer() {
  local database="$1"; shift
  docker run -d --name "$NAME" --network "$NET" -p 127.0.0.1:18445:8443 \
    --env-file "$WORK/keycloak.env" \
    -v "$WORK/existing/mail-manager-realm.json:/opt/keycloak/data/import/existing-fixture-realm.json:ro" \
    -v "$WORK/tls.crt:/lab/tls.crt:ro" -v "$WORK/tls.key:/lab/tls.key:ro" \
    "$@" "$IMAGE" start --import-realm --features=resource-indicators \
    --db=postgres --db-url-host=postgres --db-url-database="$database" --db-username=identity --cache=local \
    --hostname=https://localhost:18445 --https-certificate-file=/lab/tls.crt --https-certificate-key-file=/lab/tls.key >/dev/null
}
wait_realm() {
  local READY=0
  for i in $(seq 1 90); do
    if curl --silent --fail --max-time 2 --cacert "$WORK/tls.crt" "https://localhost:18445/realms/$1/.well-known/openid-configuration" >/dev/null; then READY=1; break; fi
    sleep 2
  done
  test "$READY" = 1 || { echo 'Disposable issuer failed readiness'; exit 1; }
}
count_realm() {
  case "$1" in existing-fixture|mail-manager) ;; *) return 1;; esac
  docker exec "$PG" psql -U identity -d identity -Atqc "SELECT count(*) FROM realm WHERE name='$1';"
}
start_issuer identity
wait_realm existing-fixture
test "$(count_realm existing-fixture)" = 1
test "$(count_realm mail-manager)" = 0
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-existing
# Backup and actual restoration rehearsal, strictly on the disposable runner database.
docker exec "$PG" pg_dump -U identity -d identity -Fc > "$WORK/identity.dump"
test -s "$WORK/identity.dump"
docker exec -i "$PG" pg_restore -l < "$WORK/identity.dump" >/dev/null
echo 'PASS: disposable PostgreSQL backup archive readable'
docker exec "$PG" createdb -U identity identity_restore
docker exec -i "$PG" pg_restore -U identity --exit-on-error -d identity_restore < "$WORK/identity.dump"
test "$(docker exec "$PG" psql -U identity -d identity_restore -Atqc "SELECT count(*) FROM realm WHERE name='existing-fixture';")" = 1
test "$(docker exec "$PG" psql -U identity -d identity_restore -Atqc "SELECT count(*) FROM realm WHERE name='mail-manager';")" = 0
docker rm -f "$NAME" >/dev/null
# Boot a restored database without supplying any realm import files: prove the credentials came from the backup.
docker run -d --name "$NAME" --network "$NET" -p 127.0.0.1:18445:8443 \
  --env-file "$WORK/keycloak.env" \
  -v "$WORK/tls.crt:/lab/tls.crt:ro" -v "$WORK/tls.key:/lab/tls.key:ro" \
  "$IMAGE" start --features=resource-indicators --db=postgres --db-url-host=postgres \
  --db-url-database=identity_restore --db-username=identity --cache=local \
  --hostname=https://localhost:18445 --https-certificate-file=/lab/tls.crt --https-certificate-key-file=/lab/tls.key >/dev/null
wait_realm existing-fixture
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-existing
echo 'PASS: restored identity backup authenticates original owner and client without realm import'
docker rm -f "$NAME" >/dev/null
start_issuer identity -v "$WORK/fixture/mail-manager-realm.json:/opt/keycloak/data/import/mail-manager-realm.json:ro"
wait_realm mail-manager
test "$(count_realm existing-fixture)" = 1
test "$(count_realm mail-manager)" = 1
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-existing
echo 'PASS: second realm imported; existing realm login and token lifecycle preserved'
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
python3 ops/mail-private-oauth-smoke.py --ci-fixture

# Real Caddy container + actual systemd socket activation/proxy binary; runner-only TLS.
# Mount only edge fixtures, never the identity database archive or realm credentials.
EDGE_DIR="$WORK/edge"
mkdir -m 700 "$EDGE_DIR"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=mail.example.invalid' \
  -addext 'subjectAltName=DNS:mail.example.invalid' \
  -keyout "$EDGE_DIR/edge.key" -out "$EDGE_DIR/edge.crt" >/dev/null 2>&1
{
  printf '{\n    admin off\n    auto_https disable_redirects\n}\n'
  sed -e 's/mail-mcp\.kairoseth\.com/mail.example.invalid/g' \
      -e 's/^mail\.example\.invalid {/https:\/\/mail.example.invalid:8443 {\n    tls \/lab\/edge.crt \/lab\/edge.key/' \
      ops/mail-mcp.kairoseth.com.caddy.example
} > "$EDGE_DIR/Caddyfile"
test -x /usr/lib/systemd/systemd-socket-proxyd
command -v systemd-socket-activate >/dev/null
systemd-socket-activate --listen="$EDGE_DIR/.mail-manager-gateway.sock" \
  /usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:18082 >/dev/null 2>&1 &
BRIDGE_PID=$!
READY=0
for i in $(seq 1 30); do
  if [ -S "$EDGE_DIR/.mail-manager-gateway.sock" ]; then READY=1; break; fi
  sleep 1
done
test "$READY" = 1 || { echo 'Disposable socket failed readiness'; exit 1; }
chmod 600 "$EDGE_DIR/.mail-manager-gateway.sock"
test "$(stat -c '%a' "$EDGE_DIR/.mail-manager-gateway.sock")" = 600
docker pull caddy:2-alpine >/dev/null
CADDY_IMAGE="$(docker image inspect --format '{{index .RepoDigests 0}}' caddy:2-alpine)"
[[ "$CADDY_IMAGE" =~ ^caddy@sha256:[0-9a-f]{64}$ ]]
printf 'MAIL_LAB_CADDY_IMAGE=%s\n' "$CADDY_IMAGE"
docker run --rm --network none \
  -v "$EDGE_DIR:/lab:ro" -v "$EDGE_DIR:/etc/caddy/sites:ro" \
  "$CADDY_IMAGE" caddy validate --config /lab/Caddyfile --adapter caddyfile >/dev/null 2>&1
docker run -d --name "$EDGE_NAME" --user 0:0 -p 127.0.0.1:18447:8443 \
  -v "$EDGE_DIR:/lab:ro" -v "$EDGE_DIR:/etc/caddy/sites:ro" \
  "$CADDY_IMAGE" caddy run --config /lab/Caddyfile --adapter caddyfile >/dev/null
READY=0
for i in $(seq 1 30); do
  if curl --noproxy '*' --resolve mail.example.invalid:18447:127.0.0.1 --cacert "$EDGE_DIR/edge.crt" \
    -fsS --max-time 3 'https://mail.example.invalid:18447/.well-known/oauth-protected-resource/mcp/mail-manager' >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done
test "$READY" = 1 || { echo 'Disposable Caddy TLS edge failed readiness'; exit 1; }
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py edge
echo 'PASS: actual Caddy TLS, restricted Unix socket bridge and authenticated MCP'

# Additive scope migration on existing disposable realm, after normal read-only edge tests.
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-prepare-migration
NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-existing

# Session boundary experiment only in its dedicated CI branch, after other checks.
if [ "${MAIL_LAB_SESSION_BOUNDARIES:-0}" = 1 ]; then
  NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-session-short
  NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-session-long
  NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-existing
fi

# Exercise reviewed production-shaped settings and rollback before any accelerated overrides.
if [ "${MAIL_LAB_SESSION_OPERATOR:-0}" = 1 ]; then
  NODE_EXTRA_CA_CERTS="$WORK/tls.crt" python3 ops/mail-issuer-lab.py verify-session-operator
fi
