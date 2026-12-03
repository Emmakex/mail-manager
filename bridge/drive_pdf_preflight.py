# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One-shot private Drive connectivity preflight. Never writes PDFs or approves mail."""
import json
import os
import re
from pathlib import Path
from drive_reviewed_pdf import PdfReference, validate_reference, fetch_reviewed_pdf

TOKEN_URI = "https://oauth2.googleapis.com/token"
DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly"
MAX_CONFIG = 32768
MAX_CREDENTIAL = 65536

def bounded_json(path, limit):
    with open(path, "rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Configuration exceeds limit")
    obj = json.loads(raw)
    if not isinstance(obj, dict):
        raise ValueError("Invalid configuration")
    return obj

def parse_preflight(obj):
    if not isinstance(obj, dict) or set(obj) != {"folder_id", "file_id", "filename", "sha256", "size"}:
        raise ValueError("Unexpected preflight configuration")
    ref = PdfReference(obj["file_id"], obj["filename"], obj["sha256"], obj["size"])
    validate_reference(ref, obj["folder_id"])
    return obj["folder_id"], ref

def validate_credential(info):
    if not isinstance(info, dict) or (
        info.get("type") != "service_account"
        or info.get("token_uri") != TOKEN_URI
        or info.get("universe_domain", "googleapis.com") != "googleapis.com"
        or not isinstance(info.get("client_email"), str)
        or not re.fullmatch(r"[a-z0-9._-]+@[a-z0-9.-]+\.iam\.gserviceaccount\.com", info["client_email"])
        or info.get("subject") is not None
    ):
        raise ValueError("Unexpected Google credential")

def token_request(request):
    """Constrain refresh traffic to the fixed Google token endpoint."""
    def call(url, method="GET", body=None, headers=None, timeout=None, **kwargs):
        if url != TOKEN_URI or method.upper() != "POST":
            raise ValueError("Unexpected OAuth endpoint")
        kwargs.pop("allow_redirects", None)
        return request(url=url, method=method, body=body, headers=headers,
                       timeout=15, allow_redirects=False, **kwargs)
    return call

def fetch_with_google(info, folder_id, ref):
    # Lazy imports keep offline tests independent of deployment dependencies.
    import requests
    from google.oauth2 import service_account
    from google.auth.transport.requests import Request
    return fetch_scoped_pdf(info, folder_id, ref, service_account.Credentials,
                            requests.Session, Request)

def fetch_scoped_pdf(info, folder_id, ref, credential_class, session_factory, request_factory):
    """Use the common old/new google-auth API; one explicit OAuth refresh.
    No AuthorizedSession automatic refresh/retry and no optional JWT keyword.
    """
    validate_credential(info)
    validate_reference(ref, folder_id)
    credentials = credential_class.from_service_account_info(
        info, scopes=[DRIVE_SCOPE])
    with session_factory() as refresh_session:
        refresh_session.trust_env = False
        credentials.refresh(token_request(request_factory(session=refresh_session)))
    token = credentials.token
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~+/-]{1,16384}=*", token) or len(token) > 16384:
        raise ValueError("Invalid OAuth access token")
    with session_factory() as session:
        session.trust_env = False
        session.headers["Authorization"] = "Bearer " + token
        return fetch_reviewed_pdf(session, folder_id, ref)

def verify_with_google(info, folder_id, ref):
    return len(fetch_with_google(info, folder_id, ref))

def main():
    directory = Path(os.environ["CREDENTIALS_DIRECTORY"])
    info = bounded_json(directory / "drive.json", MAX_CREDENTIAL)
    folder_id, ref = parse_preflight(bounded_json(directory / "preflight.json", MAX_CONFIG))
    size = verify_with_google(info, folder_id, ref)
    # No private file IDs, names, credentials, content or HTTP bodies in logs.
    print("Drive PDF preflight passed; exact bytes verified:", size)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Drive PDF preflight failed; verify private configuration and access") from None
