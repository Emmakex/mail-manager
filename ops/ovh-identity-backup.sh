#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Operator-invoked private logical backup only. Never restores, restarts or changes live identity data.
set -Eeuo pipefail
export LC_ALL=C
umask 077
test "$#" -eq 1 && [[ "$1" == check || "$1" == backup ]] || { echo 'Usage: bash ops/ovh-identity-backup.sh check|backup'; exit 2; }
test "$(id -u)" -ne 0 || { echo 'BLOCK: run as normal OVH operator'; exit 1; }
MODE="$1"
for c in docker timeout sha256sum mktemp stat getent; do command -v "$c" >/dev/null || { echo "BLOCK: missing $c"; exit 1; }; done
PG=smm-private-staging-postgres-1
KC=smm-private-staging-keycloak-1
for pair in "$PG:postgres" "$KC:keycloak"; do
  name="${pair%:*}"; service="${pair#*:}"
  observed="$(timeout 10 docker inspect --format '{{.State.Running}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}' "$name" 2>/dev/null || true)"
  test "$observed" = "true smm-private-staging $service" || { echo "BLOCK: unexpected identity container $name"; exit 1; }
done
test "$(timeout 10 docker port "$KC" 8443/tcp)" = '127.0.0.1:18445' || { echo 'BLOCK: unexpected Keycloak binding'; exit 1; }
test -z "$(timeout 10 docker port "$PG")" || { echo 'BLOCK: database port exposed'; exit 1; }
counts="$(timeout 20 docker exec "$PG" psql -X -U smmidentity -d smmidentity -v ON_ERROR_STOP=1 -Atqc "SELECT count(*) FILTER (WHERE name='smm'), count(*) FILTER (WHERE name='smm-lab'), count(*) FILTER (WHERE name='mail-manager') FROM realm;" 2>/dev/null)" || { echo 'BLOCK: realm inventory unavailable'; exit 1; }
test "$counts" = '1|1|0' || { echo 'BLOCK: unexpected realm inventory; no changes made'; exit 1; }
echo 'EXISTING_REALMS_OK: smm=1 smm-lab=1 mail-manager=0'
resolve4(){ timeout 10 getent ahostsv4 "$1" 2>/dev/null | awk '{print $1}' | sort -u; }
mail="$(resolve4 mail-mcp.kairoseth.com || true)"
social="$(resolve4 social.kairoseth.com || true)"
if [ -z "$mail" ]; then echo 'MAIL_DNS=unresolved_or_unavailable'
elif [ -n "$social" ] && [ "$mail" = "$social" ]; then echo 'MAIL_DNS=same_ipv4_set_as_social'
else echo 'MAIL_DNS=resolved_but_target_not_confirmed'; fi
echo 'IDENTITY_CHECK_OK: no database writes or service changes'
if [ "$MODE" = check ]; then exit 0; fi
# A dump includes confidential identity data. Use a fresh private directory and never print contents.
DIR="$(mktemp -d "$HOME/.mail-manager-identity-backup.XXXXXXXX")"
trap 'echo "BACKUP_INCOMPLETE: private directory retained at $DIR" >&2' ERR
test "$(stat -c '%a:%u' "$DIR")" = "700:$(id -u)"
DUMP="$DIR/identity.dump"
timeout 180 docker exec "$PG" pg_dump -U smmidentity -d smmidentity -Fc > "$DUMP" 2>"$DIR/pg_dump.stderr"
test -s "$DUMP"
test "$(stat -c '%a' "$DUMP")" = 600
timeout 60 docker exec -i "$PG" pg_restore -l < "$DUMP" >/dev/null 2>"$DIR/pg_restore.stderr"
(
  cd "$DIR"
  sha256sum identity.dump > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
)
printf 'BACKUP_ARCHIVE_OK bytes=%s\n' "$(stat -c '%s' "$DUMP")"
printf 'BACKUP_PRIVATE_DIRECTORY=%s\n' "$DIR"
echo 'BACKUP_VERIFIED_FORMAT_AND_CHECKSUM_ONLY: no live restore performed'
trap - ERR
