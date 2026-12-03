# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Bounded read-only Drive PDF import primitive. No approval or send capability."""
import hashlib
import hmac
import json
import re
from dataclasses import dataclass

MAX_PDF = 5 * 1024 * 1024
MAX_METADATA = 32 * 1024
DRIVE_BASE = "https://www.googleapis.com/drive/v3/files/"
ID = re.compile(r"[A-Za-z0-9_-]{10,150}")
HASH = re.compile(r"[a-f0-9]{64}")
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}\.pdf")

@dataclass(frozen=True)
class PdfReference:
    file_id: str
    filename: str
    sha256: str
    size: int

def validate_reference(ref, folder_id):
    if not isinstance(ref, PdfReference):
        raise ValueError("Invalid attachment reference")
    for value, pattern in ((ref.file_id, ID), (folder_id, ID),
                           (ref.filename, NAME), (ref.sha256, HASH)):
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise ValueError("Invalid attachment reference")
    if type(ref.size) is not int or not 5 <= ref.size <= MAX_PDF:
        raise ValueError("Invalid attachment size")
    if ref.file_id == folder_id:
        raise ValueError("Attachment is not a file")

SAFE_REASONS = {
    "accessNotConfigured", "SERVICE_DISABLED", "PERMISSION_DENIED",
    "insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
    "insufficientFilePermissions", "fileNotFound", "notFound",
    "authError", "UNAUTHENTICATED", "forbidden", "invalidParameter",
    "badRequest", "INVALID_ARGUMENT", "rateLimitExceeded", "userRateLimitExceeded",
    "quotaExceeded", "RESOURCE_EXHAUSTED", "backendError", "INTERNAL"
}

def rejected_request(response, phase):
    """Only numeric HTTP status and fixed allowlisted reasons leave the API."""
    reasons = set()
    try:
        body = bytearray()
        for chunk in response.iter_content(chunk_size=4096):
            if len(body) + len(chunk) > MAX_METADATA:
                break
            body.extend(chunk)
        else:
            error = json.loads(body).get("error", {})
            items = [error.get("status")]
            for key in ("errors", "details"):
                if isinstance(error.get(key), list):
                    items.extend(x.get("reason") for x in error[key] if isinstance(x, dict))
            reasons = {x for x in items if isinstance(x, str) and x in SAFE_REASONS}
    except Exception:
        pass
    return ValueError("Drive " + phase + " rejected: HTTP " + str(int(response.status_code))
                      + "; reason=" + (",".join(sorted(reasons)) or "unknown"))

def _read(session, url, params, limit):
    # The caller supplies a dedicated least-privilege authenticated session.
    # No redirects or user-provided URL; bounded body even with missing length.
    with session.get(url, params=params, stream=True, allow_redirects=False,
                     timeout=(5, 15)) as response:
        if response.status_code != 200:
            raise rejected_request(response, "download" if params.get("alt") == "media" else "metadata")
        declared = response.headers.get("Content-Length")
        if declared is not None:
            if not declared.isascii() or not declared.isdecimal() or len(declared) > 10 or int(declared) > limit:
                raise ValueError("Drive response exceeds limit")
        body = bytearray()
        for chunk in response.iter_content(chunk_size=65536):
            if len(body) + len(chunk) > limit:
                raise ValueError("Drive response exceeds limit")
            body.extend(chunk)
        return bytes(body)

def fetch_reviewed_pdf(session, folder_id, ref):
    """Return exact reviewed bytes only; does not stage, approve or dispatch.

    folder_id must come from trusted server configuration, never the CRM.
    ref must be bound to the reviewed draft by the future approval service.
    """
    validate_reference(ref, folder_id)
    url = DRIVE_BASE + ref.file_id
    raw = _read(session, url, {
        "fields": "id,name,mimeType,size,sha256Checksum,parents,trashed",
        "supportsAllDrives": "true",
    }, MAX_METADATA)
    try:
        meta = json.loads(raw)
    except (ValueError, UnicodeError):
        raise ValueError("Invalid Drive metadata") from None
    if not isinstance(meta, dict):
        raise ValueError("Invalid Drive metadata")
    checks = {
        "id": meta.get("id") == ref.file_id,
        "name": meta.get("name") == ref.filename,
        "mimeType": meta.get("mimeType") == "application/pdf",
        "trashed": meta.get("trashed") is False,
        "parents": meta.get("parents") == [folder_id],
        "size": meta.get("size") == str(ref.size),
        "sha256Checksum": meta.get("sha256Checksum") == ref.sha256,
    }
    mismatches = [field for field, valid in checks.items() if not valid]
    if mismatches:
        # Field names only. Never log the actual metadata or private IDs.
        raise ValueError("Drive metadata does not match reviewed attachment: " + ",".join(mismatches))
    pdf = _read(session, url, {"alt": "media", "supportsAllDrives": "true"}, ref.size)
    if len(pdf) != ref.size or not pdf.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF bytes")
    if not hmac.compare_digest(hashlib.sha256(pdf).hexdigest(), ref.sha256):
        raise ValueError("Attachment digest mismatch")
    return pdf
