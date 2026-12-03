# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Unprivileged, bounded one-shot Google identity / private PDF helper.
No listener, no SMTP, no approval, no request-selected credentials or paths.
"""
import json
import os
import re
import sys
import time
from pathlib import Path
from owner_google_oidc import check_config, check_opaque, exchange_verified, verified_identity
from drive_pdf_preflight import bounded_json, fetch_with_google, MAX_CREDENTIAL
from drive_reviewed_pdf import PdfReference, validate_reference

def login(request, config):
    check_config(config)
    if not isinstance(request, dict) or set(request) != {"code", "verifier", "nonce"}:
        raise ValueError("Invalid OAuth request")
    code = request["code"]
    if not isinstance(code, str) or not re.fullmatch(r"[!-~]{1,4096}", code):
        raise ValueError("Invalid authorization code")
    verifier, nonce = check_opaque(request["verifier"]), check_opaque(request["nonce"])
    claims, access = exchange_verified(config, code, verifier)
    result = verified_identity(claims, config, nonce, int(time.time()), access)
    # No token, provider claims or credentials returned.
    return {k: result[k] for k in ("subject", "authenticatedAt", "expiresAt")}

def main():
    if os.geteuid() == 0 or len(sys.argv) != 2 or sys.argv[1] not in ("login", "pdf"):
        raise ValueError("Unprivileged fixed operation required")
    directory = Path(os.environ["CREDENTIALS_DIRECTORY"])
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise ValueError("Request exceeds limit")
    request = json.loads(raw)
    if sys.argv[1] == "login":
        result = login(request, bounded_json(directory / "oauth.json", 8192))
        sys.stdout.write(json.dumps(result, separators=(",", ":")))
    else:
        if not isinstance(request, dict) or set(request) != {"file_id", "filename", "sha256", "size"}:
            raise ValueError("Invalid PDF request")
        ref = PdfReference(**request)
        config = bounded_json(directory / "drive-folder.json", 4096)
        if set(config) != {"folder_id"}:
            raise ValueError("Invalid trusted folder")
        folder = config["folder_id"]
        validate_reference(ref, folder)
        pdf = fetch_with_google(bounded_json(directory / "drive.json", MAX_CREDENTIAL), folder, ref)
        sys.stdout.buffer.write(pdf)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Private owner helper failed; no approval created.") from None
