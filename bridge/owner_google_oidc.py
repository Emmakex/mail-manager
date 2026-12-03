# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Private Google OIDC login foundation. No listener, cookie handling or approval.
Use only behind a trusted owner portal adapter. Never trust browser session claims.
"""
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from urllib.parse import urlencode, urlsplit

AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN = "https://oauth2.googleapis.com/token"
CERTS = "https://www.googleapis.com/oauth2/v1/certs"
OPAQUE = re.compile(r"[A-Za-z0-9_-]{43}")
SUBJECT = re.compile(r"[A-Za-z0-9_-]{1,128}")
LOGIN_TTL = 300
SESSION_TTL = 900
MAX_PENDING = 8
MAX_BODY = 128 * 1024

def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

def opaque():
    return b64(secrets.token_bytes(32))

def check_opaque(value):
    if not isinstance(value, str) or not OPAQUE.fullmatch(value):
        raise ValueError("Invalid login context")
    return value

def equal(a, b):
    return isinstance(a, str) and isinstance(b, str) and hmac.compare_digest(a.encode(), b.encode())

def check_config(config):
    if not isinstance(config, dict) or set(config) != {"client_id", "client_secret", "redirect_uri", "owner_subject"}:
        raise ValueError("Invalid trusted OAuth configuration")
    if not isinstance(config["client_id"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}\.apps\.googleusercontent\.com", config["client_id"]):
        raise ValueError("Invalid OAuth client")
    if not isinstance(config["client_secret"], str) or not 1 <= len(config["client_secret"]) <= 512:
        raise ValueError("Invalid OAuth credential")
    if not isinstance(config["owner_subject"], str) or not SUBJECT.fullmatch(config["owner_subject"]):
        raise ValueError("Invalid owner subject")
    u = urlsplit(config["redirect_uri"])
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment or u.path != "/auth/google/callback":
        raise ValueError("Invalid trusted callback")

def verified_identity(claims, config, nonce, now, access_token):
    # Claims must come ONLY from signature-verified google-auth output.
    if not isinstance(claims, dict) or claims.get("iss") not in ("https://accounts.google.com", "accounts.google.com"):
        raise ValueError("Unexpected identity issuer")
    if claims.get("aud") != config["client_id"] or claims.get("azp", config["client_id"]) != config["client_id"]:
        raise ValueError("Unexpected identity audience")
    if not equal(claims.get("sub"), config["owner_subject"]) or claims.get("email_verified") is not True:
        raise ValueError("Owner identity not allowed")
    if not equal(claims.get("nonce"), nonce):
        raise ValueError("Identity nonce mismatch")
    issued, expires, authenticated = (claims.get(k) for k in ("iat", "exp", "auth_time"))
    if any(type(x) is not int or x <= 0 for x in (issued, expires, authenticated)):
        raise ValueError("Missing authenticated timestamp")
    if not authenticated <= issued <= now < expires or now - issued > LOGIN_TTL:
        raise ValueError("Invalid identity lifetime")
    if not isinstance(access_token, str) or not access_token or len(access_token) > 16384:
        raise ValueError("Invalid access token")
    expected = b64(hashlib.sha256(access_token.encode("ascii")).digest()[:16])
    if not equal(claims.get("at_hash"), expected):
        raise ValueError("Access token binding mismatch")
    # Keep actual Google auth_time, not token issue time. The review controller
    # will deny approval if authentication is stale; passkey step-up is separate.
    return {"subject":claims["sub"], "sessionId":opaque(),
            "authenticatedAt":authenticated*1000,
            "expiresAt":min(expires, now+SESSION_TTL)*1000}

def exchange_verified(config, code, verifier):
    """Use Google-maintained verifier, no handwritten JWT signature validation."""
    import requests
    from google.auth.transport.requests import Request
    from google.oauth2.id_token import verify_oauth2_token
    with requests.Session() as session:
        session.trust_env = False
        with session.post(TOKEN, data={"code":code, "client_id":config["client_id"],
            "client_secret":config["client_secret"], "redirect_uri":config["redirect_uri"],
            "grant_type":"authorization_code", "code_verifier":verifier},
            timeout=(5,15), allow_redirects=False, stream=True) as response:
            if response.status_code != 200:
                raise ValueError("Google token exchange rejected")
            body=bytearray()
            for chunk in response.iter_content(chunk_size=16384):
                if len(body)+len(chunk)>MAX_BODY:
                    raise ValueError("Google token response exceeds limit")
                body.extend(chunk)
        data=json.loads(body)
        if not isinstance(data,dict) or data.get("token_type") != "Bearer":
            raise ValueError("Unexpected Google token response")
        token=data.get("id_token")
        if not isinstance(token,str) or not 1 <= len(token) <= 32768:
            raise ValueError("Invalid ID token")
        request=Request(session=session)
        def cert_request(url, method="GET", body=None, headers=None, timeout=None, **kwargs):
            if url != CERTS or method.upper() != "GET":
                raise ValueError("Unexpected certificate endpoint")
            kwargs.pop("allow_redirects", None)
            return request(url=url,method=method,body=body,headers=headers,
                           timeout=15,allow_redirects=False,**kwargs)
        claims=verify_oauth2_token(token,cert_request,audience=config["client_id"],clock_skew_in_seconds=0)
        return claims,data.get("access_token")

class GoogleOwnerLogin:
    """Single-process bounded login challenges. Browser binding is a server-issued
    opaque pre-login cookie, not a browser-supplied identity. HTTP adapter pending.
    """
    def __init__(self, config, clock=None, exchange=None):
        check_config(config)
        self._config=dict(config)
        self._clock=clock or time.time
        self._exchange=exchange or exchange_verified
        self._pending={}

    def _now(self):
        return int(self._clock())

    def start(self,browser):
        check_opaque(browser)
        now=self._now()
        self._pending={k:v for k,v in self._pending.items() if v["expires"]>now}
        if browser not in self._pending and len(self._pending)>=MAX_PENDING:
            raise ValueError("Login capacity reached")
        state,nonce,verifier=opaque(),opaque(),opaque()
        self._pending[browser]={"state":state,"nonce":nonce,"verifier":verifier,"expires":now+LOGIN_TTL}
        return AUTH+"?"+urlencode({"client_id":self._config["client_id"],
            "redirect_uri":self._config["redirect_uri"],"response_type":"code","scope":"openid email",
            "access_type":"online","state":state,"nonce":nonce,"code_challenge":b64(hashlib.sha256(verifier.encode()).digest()),
            "code_challenge_method":"S256","prompt":"select_account",
            "claims":json.dumps({"id_token":{"auth_time":{"essential":True}}},separators=(",",":"))})

    def finish(self,browser,state,code,issuer):
        check_opaque(browser)
        check_opaque(state)
        p=self._pending.get(browser)
        if not p or p["expires"]<=self._now() or not equal(state,p["state"]) or issuer!="https://accounts.google.com":
            raise ValueError("Login challenge invalid")
        if not isinstance(code,str) or not 1<=len(code)<=4096 or not code.isascii() or any(ord(c)<33 or ord(c)>126 for c in code):
            raise ValueError("Invalid authorization code")
        del self._pending[browser]
        # Consume challenge before contacting Google. No automatic replay.
        claims,access=self._exchange(self._config,code,p["verifier"])
        now=self._now()
        if now>=p["expires"]:
            raise ValueError("Login challenge expired during exchange")
        return verified_identity(claims,self._config,p["nonce"],now,access)
