# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Generate a candidate only for the exact known Mail Manager vhost."""
import re
import sys
from pathlib import Path

HOST = "mail-mcp.kairoseth.com"
GATEWAY = """reverse_proxy unix//etc/caddy/sites/.mail-manager-gateway.sock {
    header_up Host mail-mcp.kairoseth.com
    header_up -Forwarded
    header_up -X-Forwarded-For
    header_up -X-Forwarded-Host
    header_up -X-Forwarded-Proto
}"""
LOG = "log { output discard }"

def tokens(text):
    # Reject unexpected inline syntax/strings rather than try to parse a
    # general Caddyfile. Only exact previously reviewed directives accepted.
    clean = "\n".join(line.split("#", 1)[0] for line in text.splitlines())
    return re.findall(r"[^\s{}]+|[{}]", clean)

def candidate(live, fragment):
    existing = tokens(live)
    permitted = [
        tokens(HOST+" { "+LOG+" "+GATEWAY+" }"),
        tokens(HOST+" { "+GATEWAY+" "+LOG+" }"),
    ]
    if existing not in permitted:
        raise ValueError("LIVE_VHOST_NOT_EXACT_EXPECTED_SHAPE")
    clean = "\n".join(line for line in fragment.splitlines() if not line.lstrip().startswith("#")).strip()
    if not clean.endswith("}"):
        raise ValueError("INVALID_ROUTE_FRAGMENT")
    body = clean[:-1].rstrip() + "\n    handle {\n" + "\n".join("        "+line for line in GATEWAY.splitlines()) + "\n    }\n}"
    return HOST+" {\n    log {\n        output discard\n    }\n"+"\n".join("    "+line for line in body.splitlines())+"\n}\n"

if __name__ == "__main__":
    if len(sys.argv)!=4:
        raise SystemExit("USAGE: live fragment output")
    try:
        result=candidate(Path(sys.argv[1]).read_text(),Path(sys.argv[2]).read_text())
        with open(sys.argv[3],"x") as f:f.write(result)
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    print("EXACT_GATEWAY_FALLBACK_AND_DISCARD_LOG_POLICY_OK")
