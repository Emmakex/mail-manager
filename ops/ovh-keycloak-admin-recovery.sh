#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Recovery of missing master administrator, private single-node deployment only.
set -Eeuo pipefail
export LC_ALL=C
umask 077
test "$(id -u)" != 0
test -t 0
test -t 1
test "$#" = 1
[[ "$1" == check || "$1" == recover ]]
MODE="$1"
KC=smm-private-staging-keycloak-1
PG=smm-private-staging-postgres-1
IMAGE='quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3'
BASE="$HOME/smm-private-release/deploy/private"
export SMM_PRIVATE_DIR="$HOME/.smm-private-staging"
export SMM_POSTGRES_IMAGE="$(cat "$SMM_PRIVATE_DIR/postgres-image.lock")"
COMPOSE=(docker compose --project-name smm-private-staging --project-directory "$BASE" -f "$BASE/compose.yml" -f "$HOME/.smm-public-connection/realm-import.yml" -f "$HOME/.mail-manager-oauth-candidate/realm-import.yml")
WORK="$(mktemp -d)"
STOPPED=0
BACKUP=""
cleanup(){
  local rc=$?
  trap - EXIT INT TERM
  set +e
  unset RECOVERY_PASSWORD
  if [ "$STOPPED" = 1 ]; then
    echo "RESTORING_ORIGINAL_KEYCLOAK"
    if docker start "$KC" >/dev/null; then
      if wait_issuer; then echo "ORIGINAL_KEYCLOAK_RESTARTED"; else echo "KEYCLOAK_HEALTH_REQUIRES_REVIEW"; rc=1; fi
    else
      echo "KEYCLOAK_RESTART_REQUIRES_MANUAL_REVIEW"
      rc=1
    fi
  fi
  rm -rf -- "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
wait_issuer(){
  for i in $(seq 1 60); do
    if curl --noproxy '*' --cacert "$WORK/issuer-ca.crt" --silent --fail --max-time 3 \
      https://localhost:18445/realms/mail-manager/.well-known/openid-configuration >/dev/null &&
      curl --noproxy '*' --cacert "$WORK/issuer-ca.crt" --silent --fail --max-time 3 \
      https://localhost:18445/realms/smm/.well-known/openid-configuration >/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}
sudo cat /etc/mail-manager-oauth/issuer-ca.crt > "$WORK/issuer-ca.crt"
test -s "$WORK/issuer-ca.crt"
# Check exact live configuration against the three-file Compose definition without printing credentials.
python3 - "$KC" "$PG" "$IMAGE" "$BASE" "$SMM_PRIVATE_DIR" <<'PY'
import os,json,subprocess,sys
kc,pg,image,base,private=sys.argv[1:]
def run(*a):
    return subprocess.check_output(a,stderr=subprocess.DEVNULL,timeout=30)
stage="CONTAINER_INSPECT"
def check(ok,label):
    global stage
    stage=label
    if not ok: raise ValueError(label)
def passed(label):
    print(label+"_OK",flush=True)
try:
    k,p=json.loads(run("docker","inspect",kc,pg))
    check(k["State"]["Running"] and p["State"]["Running"],"CONTAINERS_RUNNING")
    check(k["Config"]["Image"]==image,"PINNED_IMAGE")
    labels=k["Config"]["Labels"]
    check(labels["com.docker.compose.project"]=="smm-private-staging","COMPOSE_PROJECT")
    check(labels["com.docker.compose.service"]=="keycloak","COMPOSE_SERVICE")
    paths=[base+"/compose.yml",os.path.expanduser("~/.smm-public-connection/realm-import.yml"),os.path.expanduser("~/.mail-manager-oauth-candidate/realm-import.yml")]
    check(labels["com.docker.compose.project.config_files"]==",".join(paths),"COMPOSE_FILES")
    check(labels["com.docker.compose.project.working_dir"]==base,"COMPOSE_WORKDIR")
    check(run("docker","port",kc,"8443/tcp").decode().strip()=="127.0.0.1:18445","ISSUER_LOOPBACK")
    check(not run("docker","port",pg).strip(),"DATABASE_NOT_EXPOSED")
    passed("CONTAINER_BINDINGS")
    cmd=["docker","compose","--project-name","smm-private-staging","--project-directory",base]
    for path in paths:cmd+=["-f",path]
    stage="COMPOSE_RENDER"
    cfg=json.loads(run(*cmd,"config","--format","json"))
    svc=cfg["services"]["keycloak"]
    check(svc["image"]==image,"COMPOSE_IMAGE")
    check(svc["command"]==k["Config"]["Cmd"],"COMPOSE_COMMAND_MATCH")
    expected=["start","--import-realm","--features=resource-indicators","--db=postgres","--db-url-host=postgres","--db-url-database=smmidentity","--db-username=smmidentity","--cache=local","--hostname=https://localhost:18443","--https-certificate-file=/lab/tls.crt","--https-certificate-key-file=/lab/tls.key"]
    check(k["Config"]["Cmd"]==expected,"EXPECTED_COMMAND")
    check(k["Config"]["Entrypoint"]==["/opt/keycloak/bin/kc.sh"],"KEYCLOAK_ENTRYPOINT")
    check(not svc.get("entrypoint") and not svc.get("container_name"),"NO_ENTRYPOINT_OVERRIDE")
    passed("COMPOSE_COMMAND")
    stage="IMAGE_DEFAULT_ENVIRONMENT"
    pinned=json.loads(run("docker","image","inspect",image))[0]
    check(pinned["Id"]==k["Image"],"EXACT_IMAGE_ID")
    liveenv=dict(item.split("=",1) for item in k["Config"]["Env"])
    desired=svc.get("environment",{})
    check(isinstance(desired,dict) and bool(desired.get("KC_DB_PASSWORD")),"DB_CREDENTIAL_PRESENT")
    # Docker inherits image ENV defaults. Compare every live KC_* value with the
    # actual immutable image plus Compose overrides, never print values.
    defaults=dict(item.split("=",1) for item in pinned["Config"].get("Env",[]))
    mismatches=[key for key,v in desired.items() if v is None or liveenv.get(key)!=str(v)]
    check(not mismatches,"COMPOSE_ENVIRONMENT_MATCH")
    inherited={key:value for key,value in defaults.items() if key.startswith("KC_") and key not in desired}
    check(all(liveenv.get(key)==value for key,value in inherited.items()),"IMAGE_ENVIRONMENT_MATCH")
    check(all(key in desired or key in inherited for key in liveenv if key.startswith("KC_")),"NO_UNKNOWN_KEYCLOAK_ENV")
    passed("ENVIRONMENT_BINDINGS")
    stage="MOUNT_INVENTORY"
    mounts={(m["Source"],m["Destination"],m["RW"]) for m in k["Mounts"]}
    wanted={(m["source"],m["target"],not m.get("read_only",False)) for m in svc.get("volumes",[])}
    check(mounts==wanted,"MOUNTS_MATCH")
    check(all(m["type"]=="bind" and m.get("read_only") for m in svc["volumes"]),"READONLY_BIND_MOUNTS")
    passed("MOUNT_BINDINGS")
    kn=set(k["NetworkSettings"]["Networks"]);pn=set(p["NetworkSettings"]["Networks"])
    check(len(kn)==1 and kn==pn,"SAME_PRIVATE_NETWORK")
    stage="NETWORK_INSPECT"
    network=json.loads(run("docker","network","inspect",next(iter(kn))))[0]
    check(set(network["Containers"])=={k["Id"],p["Id"]},"ONLY_EXPECTED_NETWORK_MEMBERS")
    check(network["Labels"]["com.docker.compose.project"]=="smm-private-staging","NETWORK_PROJECT")
    print("EXACT_COMPOSE_AND_PRIVATE_DATABASE_OK")
except Exception as e:
    print("RECOVERY_PREFLIGHT_STOPPED",stage,type(e).__name__,file=sys.stderr)
    print("NO_RECOVERY_MUTATION_ATTEMPTED",file=sys.stderr)
    sys.exit(1)
PY
inventory(){
  docker exec "$PG" psql -X -U smmidentity -d smmidentity -v ON_ERROR_STOP=1 -Atqc \
    "SELECT count(*) FILTER (WHERE name='master'),count(*) FILTER (WHERE name='smm'),count(*) FILTER (WHERE name='smm-lab'),count(*) FILTER (WHERE name='mail-manager') FROM realm;"
}
master_users(){
  docker exec "$PG" psql -X -U smmidentity -d smmidentity -v ON_ERROR_STOP=1 -Atqc \
    "SELECT count(*) FROM user_entity u JOIN realm r ON u.realm_id=r.id WHERE r.name='master';"
}
test "$(inventory)" = "1|1|1|1"
test "$(master_users)" = "0"
wait_issuer
for UNIT in mail-manager-oauth-gateway.service mail-crm-prepare.socket mail-crm-status.timer; do
  systemctl is-active --quiet "$UNIT"
done
echo "MASTER_WITHOUT_LOCAL_ADMIN_CONFIRMED"
echo "EXISTING_ISSUER_AND_SERVICES_OK"
if [ "$MODE" = check ]; then
  echo "NO_CHANGES"
  exit 0
fi
printf 'This briefly interrupts both OAuth connectors. Type RECOVER KEYCLOAK ADMIN: '
read -r CONFIRM
test "$CONFIRM" = "RECOVER KEYCLOAK ADMIN"
# Never print credentials, their length, or any database output.
abort_before_mutation(){
  printf '%s\n' "$1" NO_RECOVERY_MUTATION_ATTEMPTED >&2
  exit 1
}
if ! IFS= read -r -s -p 'Choose a new temporary admin password (at least 20 characters): ' RECOVERY_PASSWORD; then
  printf '\n'
  abort_before_mutation RECOVERY_PASSWORD_INPUT_FAILED
fi
printf '\n'
if ! IFS= read -r -s -p 'Repeat temporary password: ' REPEAT; then
  printf '\n'
  abort_before_mutation RECOVERY_PASSWORD_CONFIRMATION_INPUT_FAILED
fi
printf '\n'
if [ "$RECOVERY_PASSWORD" != "$REPEAT" ]; then
  unset REPEAT
  abort_before_mutation RECOVERY_PASSWORD_MISMATCH
fi
unset REPEAT
[ "${#RECOVERY_PASSWORD}" -ge 20 ] || abort_before_mutation RECOVERY_PASSWORD_TOO_SHORT
echo RECOVERY_PASSWORD_VALIDATED
BACKUP="$(mktemp -d "$HOME/.keycloak-recovery-backup.XXXXXXXX")" || abort_before_mutation RECOVERY_BACKUP_DIRECTORY_FAILED
echo "PRIVATE_BACKUP_DIRECTORY=$BACKUP"
timeout 180 docker exec "$PG" pg_dump -U smmidentity -d smmidentity -Fc > "$BACKUP/identity.dump" 2>"$BACKUP/pg_dump.stderr" || abort_before_mutation RECOVERY_BACKUP_DUMP_FAILED
test -s "$BACKUP/identity.dump" || abort_before_mutation RECOVERY_BACKUP_EMPTY
timeout 60 docker exec -i "$PG" pg_restore -l < "$BACKUP/identity.dump" >/dev/null 2>"$BACKUP/pg_restore.stderr" || abort_before_mutation RECOVERY_BACKUP_VALIDATION_FAILED
(cd "$BACKUP"; sha256sum identity.dump > SHA256SUMS && sha256sum -c SHA256SUMS >/dev/null) || abort_before_mutation RECOVERY_BACKUP_CHECKSUM_FAILED
echo "IDENTITY_BACKUP_ARCHIVE_OK"
test "$(inventory)" = "1|1|1|1"
test "$(master_users)" = "0"
STOPPED=1
docker stop --time 30 "$KC" >/dev/null
test "$(docker inspect --format '{{.State.Running}}' "$KC")" = false
test "$(docker inspect --format '{{.State.Running}}' "$PG")" = true
echo "KEYCLOAK_NODE_STOPPED_POSTGRES_ACTIVE"
# The one-off container inherits the verified Compose environment and database network.
# Do not publish service ports, import realms, recreate production containers or pass password as CLI value.
export RECOVERY_PASSWORD
"${COMPOSE[@]}" run --rm --no-deps --pull never -T -e RECOVERY_PASSWORD keycloak \
  bootstrap-admin user --username mail-manager-recovery --password:env RECOVERY_PASSWORD --no-prompt \
  --features=resource-indicators --db=postgres --db-url-host=postgres --db-url-database=smmidentity --db-username=smmidentity
unset RECOVERY_PASSWORD
echo "TEMPORARY_ADMIN_BOOTSTRAPPED"
docker start "$KC" >/dev/null
wait_issuer
STOPPED=0
test "$(inventory)" = "1|1|1|1"
test "$(master_users)" = "1"
test "$(docker exec "$PG" psql -X -U smmidentity -d smmidentity -v ON_ERROR_STOP=1 -Atqc "SELECT count(*) FROM user_entity u JOIN realm r ON u.realm_id=r.id WHERE r.name='master' AND u.username='mail-manager-recovery' AND u.enabled=true;")" = "1"
for UNIT in mail-manager-oauth-gateway.service mail-crm-prepare.socket mail-crm-status.timer; do systemctl is-active --quiet "$UNIT"; done
echo "KEYCLOAK_RECOVERY_OK"
echo "EXISTING_REALMS_PRESERVED"
echo "NO_SCOPE_MUTATION"
echo "NO_EMAIL_SENT"
echo "Temporary admin: mail-manager-recovery. Remove it via official admin API after migration."
