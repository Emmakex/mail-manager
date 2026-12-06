# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Bind identity from a trusted private TLS token response to its access token.
Not a general JWT verifier: never use this for caller-supplied tokens.
"""
import base64
import hashlib
import hmac
import json
import time
from mail_prepare_scope import require

def decode_part(part):
    try:
        value=json.loads(base64.urlsafe_b64decode(part+"="*(-len(part)%4)))
    except Exception:
        raise ValueError("OIDC_TOKEN_FORMAT") from None
    require(isinstance(value,dict),"OIDC_TOKEN_FORMAT")
    return value

def verify_admin_identity(payload,access_claims,target,now=None):
    raw=payload.get("id_token")
    access=payload.get("access_token")
    require(isinstance(raw,str) and 0<len(raw)<32768 and len(raw.split("."))==3,"OIDC_ID_TOKEN_MISSING")
    require(isinstance(access,str) and 0<len(access)<32768,"OIDC_ACCESS_TOKEN_MISSING")
    header,claims,_=raw.split(".")
    header=decode_part(header)
    claims=decode_part(claims)
    # Claims are read only from the same authenticated issuer's HTTPS response.
    # Require the OIDC at_hash to match the exact returned access token.
    alg=header.get("alg")
    algorithms={"RS256":"sha256","PS256":"sha256","ES256":"sha256",
                "RS384":"sha384","PS384":"sha384","ES384":"sha384",
                "RS512":"sha512","PS512":"sha512","ES512":"sha512"}
    require(isinstance(alg,str) and alg in algorithms,"OIDC_SIGNING_ALGORITHM")
    digest=hashlib.new(algorithms[alg],access.encode("ascii")).digest()
    expected=base64.urlsafe_b64encode(digest[:len(digest)//2]).decode("ascii").rstrip("=")
    at_hash=claims.get("at_hash")
    require(isinstance(at_hash,str) and hmac.compare_digest(at_hash,expected),"OIDC_ACCESS_HASH_MISMATCH")
    require(claims.get("sub")==target,"OIDC_SUBJECT_MISMATCH")
    require(claims.get("aud") in ("admin-cli",["admin-cli"]) and claims.get("azp")=="admin-cli","OIDC_CLIENT_MISMATCH")
    require(claims.get("iss") in ("https://localhost:18443/realms/master","https://localhost:18445/realms/master")
            and claims.get("iss")==access_claims.get("iss"),"OIDC_ISSUER_MISMATCH")
    now=int(time.time()) if now is None else now
    require(type(claims.get("exp")) is int and claims["exp"]>now,"OIDC_EXPIRED")
    require(type(claims.get("iat")) is int and now-120<=claims["iat"]<=now+10,"OIDC_ISSUED_AT")
    require("sub" not in access_claims or access_claims["sub"]==target,"OIDC_ACCESS_SUBJECT_MISMATCH")
    require(access_claims.get("azp")=="admin-cli","OIDC_ACCESS_CLIENT_MISMATCH")
    return True
