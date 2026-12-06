#!/usr/bin/env bash
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
# Read-only inventory, no secrets, config dumps, writes, service changes or authenticated mail requests.
set -Eeuo pipefail
export LC_ALL=C
test "$#" -eq 0 || { echo 'Usage: bash ops/ovh-oauth-preflight.sh'; exit 2; }
for c in ss curl timeout python3 systemctl; do command -v "$c" >/dev/null || { echo "BLOCK: missing $c"; exit 1; }; done
echo 'MAIL_OAUTH_OVH_PREFLIGHT_V1'
if command -v node >/dev/null; then node --version; else echo 'node=missing'; fi
if command -v free >/dev/null; then free -m | awk '/^Mem:/{printf "memory_available_mib=%s\n",$7}'; fi
df -Pk / | awk 'NR==2{printf "root_available_kib=%s\n",$4}'
for unit in mail-manager-staging.service mail-manager-remote.service mail-crm-status.timer; do
  state="$(timeout 5 systemctl is-active "$unit" 2>/dev/null || true)"
  case "$state" in active|inactive|failed|activating|deactivating) ;; *) state=unknown;; esac
  printf '%s=%s\n' "$unit" "$state"
done
for unit in smm-public-connection.service mail-manager-oauth-gateway.service; do
  state="$(timeout 5 systemctl --user show "$unit" --property=LoadState --value 2>/dev/null || true)"
  case "$state" in loaded|not-found|masked|error) ;; *) state=unknown;; esac
  printf '%s.load=%s\n' "$unit" "$state"
done
listeners="$(ss -H -ltn)"
for port in 18081 18082 18445 18765 18766 18866; do
  awk -v p="$port" '$4 ~ (":" p "$"){n++;if($4=="127.0.0.1:" p || $4=="[::1]:" p)loop++;else other++}
    END{printf "tcp[%s]=%s loopback=%d other=%d\n",p,n?"occupied":"free",loop,other}' <<< "$listeners"
done
if command -v docker >/dev/null; then
  for container in kairoseth-edge-caddy smm-private-staging-keycloak-1; do
    running="$(timeout 8 docker inspect --format '{{.State.Running}}' "$container" 2>/dev/null || true)"
    case "$running" in true|false) ;; *) running=unknown;; esac
    printf '%s.running=%s\n' "$container" "$running"
  done
  binding="$(timeout 8 docker port smm-private-staging-keycloak-1 8443/tcp 2>/dev/null || true)"
  if [ "$binding" = '127.0.0.1:18445' ]; then echo 'issuer_binding=expected_loopback'; else echo 'issuer_binding=unknown_or_different'; fi
  # Read the active route tree only into a bounded parser; never display config, headers, upstream addresses or other domains.
  if timeout 8 docker exec kairoseth-edge-caddy wget -q -O - http://127.0.0.1:2019/config/ 2>/dev/null | python3 -c '
import json,sys,fnmatch
try:
    raw=sys.stdin.buffer.read(4*1024*1024+1)
    if len(raw)>4*1024*1024: raise ValueError()
    doc=json.loads(raw)
    if not isinstance(doc,dict): raise ValueError()
    hosts=[]; paths=[]
    def visit(x):
        if isinstance(x,dict):
            for m in x.get("match",[]):
                if isinstance(m,dict):
                    hosts.extend(y.lower() for y in m.get("host",[]) if isinstance(y,str))
                    paths.extend(y for y in m.get("path",[]) if isinstance(y,str))
            for v in x.values(): visit(v)
        elif isinstance(x,list):
            for v in x: visit(v)
    visit(doc.get("apps",{}).get("http",{}))
    host="mcp.kairoseth.com"
    print("legacy_host_exact_match="+("yes" if host in hosts else "no"))
    print("legacy_host_wildcard_candidate="+("yes" if any("*" in x and fnmatch.fnmatchcase(host,x) for x in hosts) else "no"))
    for label,p in [("legacy_mcp","/mcp/mail-manager"),("mail_metadata","/.well-known/oauth-protected-resource/mcp/mail-manager"),("mail_as_metadata","/.well-known/oauth-authorization-server/realms/mail-manager"),("mail_realm","/realms/mail-manager/protocol/openid-connect/auth"),("shared_assets","/resources/example/login/keycloak/css/login.css")]:
        exact=p in paths
        wildcard=any("*" in x and fnmatch.fnmatchcase(p,x) for x in paths)
        print(label+"_path_exact_any_host="+("yes" if exact else "no"))
        print(label+"_path_wildcard_candidate_any_host="+("yes" if wildcard else "no"))
except Exception:
    sys.exit(1)
'; then :; else echo 'caddy_route_inventory=unknown'; fi
else echo 'docker=missing'; fi
# Public requests have no Authorization, cookie, secret, callback or response-body logging.
BASE='https://mcp.kairoseth.com'
for pair in 'legacy_mcp:/mcp/mail-manager' 'mail_metadata:/.well-known/oauth-protected-resource/mcp/mail-manager' 'mail_as_metadata:/.well-known/oauth-authorization-server/realms/mail-manager' 'site_health:/healthz'; do
  label="${pair%%:*}"; path="${pair#*:}"
  status="$(curl --noproxy '*' -s --max-time 8 -o /dev/null -w '%{http_code}' "$BASE$path" || true)"
  [[ "$status" =~ ^[0-9]{3}$ ]] || status=unknown
  printf '%s.http=%s\n' "$label" "$status"
done
echo 'MAIL_OAUTH_OVH_PREFLIGHT_END: inventory only; no deployment'
